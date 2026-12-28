import type { Protocol } from "./protocols";
import type { Price } from "./prices";
import type { KeyRecord, ModelPause } from "./keys";

export const CATALOG = "https://opencode.ai/console/api/v1/models";
export const PROVIDERS = [
  { id: "opencode", name: "OpenCode" },
  { id: "openai", name: "OpenAI" },
  { id: "groq", name: "Groq" },
  { id: "openrouter", name: "OpenRouter" },
] as const;
export type ProviderId = (typeof PROVIDERS)[number]["id"];
export function providerName(id: ProviderId = "opencode") {
  return PROVIDERS.find(p => p.id === id)?.name ?? id;
}

const bases = {
  openai: "https://api.openai.com/v1",
  groq: "https://api.groq.com/openai/v1",
  openrouter: "https://openrouter.ai/api/v1",
};

export function catalogURL(id: ProviderId = "opencode") {
  return id === "opencode" ? CATALOG : bases[id] + "/models";
}

// The identity stored with the key determines where the key may be sent.
// Endpoints in unauthenticated metadata never expand this set.
export function validEndpoint(url: string, provider: ProviderId = "opencode") {
  if (provider === "opencode") return url === CATALOG || url.startsWith("https://opencode.ai/inference/");
  return Object.hasOwn(bases, provider) && (url === catalogURL(provider) ||
    url === bases[provider] + "/chat/completions" ||
    (provider === "openai" && url === bases.openai + "/responses"));
}

const efforts = ["None", "Minimal", "Low", "Medium", "High", "XHigh", "Max"];
const standard = ["Low", "Medium", "High"];

export const effortName = (level: string) => ({ None: "effortNone", Minimal: "effortMinimal", Low: "effortLow", Medium: "effortMedium",
  High: "effortHigh", XHigh: "effortXHigh", Max: "effortMax", Ultra: "effortUltra" } as const)[level] ?? "effortAuto";

// A model list may expose a narrower set than the protocol supports.
export function effortOptions(model?: ListedModel): string[] {
  const options = ["Auto"];
  if (!model?.route) return options;
  const { provider, route } = model;
  const id = model.id.replace(/-\d{4}-\d{2}-\d{2}$/, "");
  if (provider === "openrouter") return [...options, ...(model.efforts ?? [])];
  if (provider === "groq") {
    if (/^openai\/gpt-oss-(20|120)b$/.test(id)) options.push(...standard);
    if (id.startsWith("qwen/qwen3")) options.push("None");
    if (id === "qwen/qwen3.8-27b") options.push(...standard);
    return options;
  }
  if (!["openai", "opencode", "opencode-go"].includes(provider) ||
      !["chat-completions", "responses"].includes(route.protocol)) return options;
  if (/^o(1|3|4)(-mini)?$/.test(id)) options.push(...standard);
  if (/^gpt-5(-mini|-nano)?$/.test(id)) options.push("Minimal", ...standard);
  if (id === "gpt-5.1") options.push("None", ...standard);
  if (/^gpt-5\.(2|4|5)$/.test(id)) options.push("None", ...standard, "XHigh");
  if (route.protocol === "responses") {
    if (id === "gpt-6-luna") options.push("None", ...standard, "XHigh", "Max");
    if (id === "gpt-6.3-astra") options.push(...standard, "XHigh", "Max");
  }
  return options;
}

function directCatalog(raw: Record<string, unknown>, provider: keyof typeof bases) {
  if (!Object.hasOwn(bases, provider) || !Array.isArray(raw.data)) throw new Error("Invalid catalog");
  const models = new Map<string, ListedModel>();
  for (const entry of raw.data) {
    if (!object(entry) || typeof entry.id !== "string" || !entry.id.trim() || entry.active === false) continue;
    const id = entry.id;
    const base = bases[provider];
    const value = JSON.stringify([provider, id, base]);
    const protocol: Protocol = provider === "openai" && /^(gpt-[56]|o[134]|codex)/.test(id)
      ? "responses" : "chat-completions";
    const arch = object(entry.architecture) ? entry.architecture : {};
    // OpenAI's /models mixes chat, legacy completion, embeddings, audio and image IDs.
    const chat = provider === "openai" ? /^(gpt-[456]|gpt-3\.5-turbo(?!-instruct)|o[134]\b|chatgpt-|codex-)/.test(id)
        && !/audio|tts|transcribe|realtime|search|image|moderation|deep-research|embedding/.test(id)
      : provider === "groq" ? !/whisper|tts|guard|safeguard|speech|moderation|orpheus/i.test(id)
      : [arch.input_modalities, arch.output_modalities].every(m => !Array.isArray(m) || m.includes("text"));
    const limit = Number(entry.context_length ?? entry.context_window);
    const reasoning = object(entry.reasoning) ? entry.reasoning : {};
    const levels = reasoning.supported_efforts;
    models.set(value, {
      id, provider, value, kind: chat ? "chat" : "other",
      name: typeof entry.name === "string" && entry.name.trim() ? entry.name : id,
      context: Number.isSafeInteger(limit) && limit > 0 ? limit : undefined,
      route: chat ? { base, protocol } : undefined,
      efforts: efforts.filter(e => !(e === "None" && reasoning.mandatory === true) &&
        (levels === null || (Array.isArray(levels) && levels.includes(e.toLowerCase())))),
    });
  }
  return [...models.values()].sort((a, b) => a.name.localeCompare(b.name));
}

export type Rate = { remaining: number; limit?: number; resetsAt?: number };

export interface ListedModel {
  id: string;
  name: string;
  provider: string;
  value: string;
  kind: string;
  context?: number;
  efforts?: string[];
  // False when using the model may cost money. Undefined for direct API models.
  free?: boolean;
  price?: Price;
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

export function readCatalog(raw: unknown, service: ProviderId = "opencode"): ListedModel[] {
  if (!object(raw)) throw new Error("Invalid catalog");
  const models = new Map<string, ListedModel>();
  if (service !== "opencode") return directCatalog(raw, service);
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
  return !!m.route && !c.record.disabled && (c.record.cooldownUntil ?? 0) <= now
    && (c.record.modelPauses?.[m.value]?.until ?? 0) <= now;
}

// A client restriction affects the whole route until the last of them ends, also for keys
// that are ready. Ordinary limits belong only to the responding key: the earliest retry
// counts, and only when all keys wait.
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
  // Skip cross-key lookups for models with no pending pause in any catalog.
  const paused = new Set<string>();
  for (const { record } of connections) {
    for (const [value, pause] of Object.entries(record.modelPauses ?? {})) {
      if (pause?.until > now) paused.add(value);
    }
  }
  const options = new Map<string, ListedModel & { ready: number; pause?: ModelPause }>();
  for (const c of connections) {
    if (c.record.disabled) continue;
    for (const m of c.models ?? []) {
      if (!m.route) continue;
      const option = options.get(m.value) ?? { ...m, ready: 0, pause: paused.has(m.value) ? modelPause(connections, m.value, now) : undefined };
      if (!option.pause && available(c, m, now)) option.ready++;
      options.set(m.value, option);
    }
  }
  return [...options.values()].sort((a, b) => a.name.localeCompare(b.name)
    || a.provider.localeCompare(b.provider) || a.value.localeCompare(b.value));
}

// The engine puts the name of the service first, which only takes room next to a chat.
export const plainName = (name: string) => name.replace(/^OpenCode API \/ /, "");

export function sourceName(m: ListedModel) {
  return m.provider === "opencode-go" ? "Go" : PROVIDERS.find(p => p.id === m.provider)?.name ?? m.provider;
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
