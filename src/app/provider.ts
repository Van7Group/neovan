import type { Protocol } from "./protocols";
import type { KeyRecord, ModelPause } from "./keys";

export const CATALOG = "https://opencode.ai/console/api/v1/models";
export type Rate = { remaining: number; limit?: number; resetsAt?: number };

export interface ListedModel {
  id: string;
  name: string;
  provider: string;
  value: string;
  kind: string;
  context?: number;
  route?: { protocol: Protocol; base: string; output?: number };
}

// Catalogs are deliberately kept in memory. Console serves private, no-store data.
export interface Connection {
  record: KeyRecord;
  models?: ListedModel[];
  checkedAt?: number;
  catalogError?: number;
  refreshing?: boolean;
}

function object(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

const protocols: Protocol[] = ["chat-completions", "responses", "messages", "generate-content"];

function routeFor(provider: string, model: Record<string, unknown>): ListedModel["route"] {
  if (!object(model.api)) return;
  for (const protocol of protocols) {
    const api = model.api[protocol];
    if (!object(api) || typeof api.base_url !== "string") continue;
    const base = api.base_url.replace(/\/+$/, "");
    // Never send authorization to an arbitrary URL from catalog metadata.
    const root = "https://opencode.ai/inference/";
    const family = protocol === "generate-content" ? "google/v1beta"
      : protocol === "messages" ? "anthropic/v1" : "openai/v1";
    const trusted = provider === "opencode" ? base === root + family
      : provider === "opencode-go" ? base === root + "go/" + family
      : provider.startsWith("console-") && /^https:\/\/opencode\.ai\/inference\/custom\/[\w-]+$/.test(base);
    if (!trusted) continue;
    const output = object(model.limit) ? Number(model.limit.output) : 0;
    return { protocol, base, output: Number.isSafeInteger(output) && output > 0 ? output : undefined };
  }
}

export function readCatalog(raw: unknown): ListedModel[] {
  if (!object(raw)) throw new Error("Invalid catalog");
  const models = new Map<string, ListedModel>();
  for (const [provider, entry] of Object.entries(raw)) {
    if (!object(entry) || !object(entry.models)) throw new Error("Invalid provider");
    for (const [id, model] of Object.entries(entry.models)) {
      if (!object(model) || !id || (model.id !== undefined && model.id !== id)) continue;
      const kind = typeof model.type === "string" ? model.type : "chat";
      const name = typeof model.name === "string" && model.name ? model.name : id;
      // Free-tier models are offered by the Console list for this key's
      // workspace (e.g. with the "Free models" API toggle on), so they get a
      // route like any other chat model; the provider decides at request time.
      const route = kind === "chat" ? routeFor(provider, model) : undefined;
      // Different providers can expose the same model ID.
      const value = JSON.stringify([provider, id, route?.base]);
      const limit = object(model.limit) ? Number(model.limit.context) : 0;
      const context = Number.isSafeInteger(limit) && limit > 0 ? limit : undefined;
      models.set(value, { id, name, provider, value, kind, route, context });
    }
  }
  return [...models.values()].sort((a, b) => a.name.localeCompare(b.name));
}

export function available(c: Connection, m: ListedModel, now: number) {
  return !!m.route && !c.record.disabled && c.record.cooldownUntil <= now
    && (c.record.modelPauses?.[m.value]?.until ?? 0) <= now;
}

// A client restriction can affect the whole route. Ordinary limits belong
// only to the responding key. Show the earliest retry when all keys wait.
export function modelPause(connections: Connection[], value: string, now: number) {
  let first: ModelPause | undefined;
  let client: ModelPause | undefined;
  let ready = false;
  for (const c of connections) {
    if (c.record.disabled) continue;
    const pause = c.record.modelPauses?.[value];
    if (pause?.clientHint && pause.until > (client?.until ?? now)) client = pause;
    if (!c.models?.some(m => m.value === value && m.route)) continue;
    if (pause && pause.until > now) {
      if (!first || pause.until < first.until) first = pause;
    } else if (c.record.cooldownUntil <= now) ready = true;
  }
  return client ?? (ready ? undefined : first);
}

export function chatModels(connections: Connection[], now: number) {
  const options = new Map<string, ListedModel & { ready: number; pause?: ModelPause }>();
  for (const c of connections) {
    if (c.record.disabled) continue;
    for (const m of c.models ?? []) {
      if (!m.route) continue;
      const option = options.get(m.value) ?? { ...m, ready: 0, pause: modelPause(connections, m.value, now) };
      if (!option.pause && available(c, m, now)) option.ready++;
      options.set(m.value, option);
    }
  }
  return [...options.values()].sort((a, b) => a.name.localeCompare(b.name)
    || a.provider.localeCompare(b.provider) || a.value.localeCompare(b.value));
}

export function sourceName(m: ListedModel) {
  return m.provider === "opencode-go" ? "Go" : m.provider === "opencode" ? "OpenCode" : m.provider;
}

export function retryAt(value: string | null, now: number): number {
  const v = value?.trim();
  if (v && /^\d+$/.test(v)) {
    const time = now + Number(v) * 1000;
    if (Number.isFinite(new Date(time).getTime())) return time;
  }
  const date = v && /[a-z]/i.test(v) ? Date.parse(v) : NaN;
  return date > now ? date : now + 60_000;
}

// Optional inference headers describe the last request, not a workspace balance.
export function readRate(headers: Headers, unit: "requests" | "tokens", now: number): Rate | undefined {
  const remaining = headers.get("x-ratelimit-remaining-" + unit);
  if (!remaining || !/^\d+$/.test(remaining)) return;
  const limit = Number(headers.get("x-ratelimit-limit-" + unit));
  const reset = headers.get("x-ratelimit-reset-" + unit) ?? "";
  let resetsAt: number | undefined;
  if (/^\d+$/.test(reset)) {
    const n = Number(reset);
    resetsAt = n >= 1e12 ? n : n >= 1e9 ? n * 1000 : now + 1000 * n;
  } else if (/^(?:\d+(?:\.\d+)?(?:ms|[smhd]))+$/.test(reset)) {
    resetsAt = now;
    for (const part of reset.matchAll(/(\d+(?:\.\d+)?)(ms|[smhd])/g)) {
      resetsAt += Number(part[1]) * ({ ms: 1, s: 1000, m: 60000, h: 3600000, d: 86400000 }[part[2]] ?? 0);
    }
  } else if (reset) resetsAt = Date.parse(reset);
  return {
    remaining: Number(remaining),
    limit: Number.isFinite(limit) && limit > 0 ? limit : undefined,
    resetsAt: resetsAt && Number.isFinite(new Date(resetsAt).getTime()) ? resetsAt : undefined,
  };
}
