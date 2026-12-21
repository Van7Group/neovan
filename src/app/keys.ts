import { PROVIDERS, validEndpoint, type ProviderId, type Rate } from "./provider";
import { isTauri } from "./updates";

// Provider API keys entered by the user in Settings. They live only in this
// device's local storage (profile of the installed app / browser) and are
// never sent anywhere except to the provider itself.

export type ModelPause = { name: string; until: number; estimated?: boolean; free?: boolean; clientHint?: boolean };

export interface KeyRecord {
  id: string;
  provider?: ProviderId;
  secret: string;
  successes?: number;
  failures?: number;
  limited?: number;
  input?: number;
  output?: number;
  lastRequestAt?: number;
  lastModel?: string;
  requestRate?: Rate;
  tokenRate?: Rate;
  addedAt: number;
  requests: number;
  messages?: number;
  modelPauses?: Record<string, ModelPause>;
  cooldownUntil: number;
  disabled: boolean;
  lastStatus?: number;
}

const STORAGE_KEY = "neovan.keys.opencode.v1";
// Earlier builds send every entry in STORAGE_KEY to OpenCode. Keep other keys out on downgrade.
const DIRECT_KEY = "neovan.keys.direct.v1";
const PTR_KEY = "neovan.keys.opencode.ptr";

export function loadKeys(): KeyRecord[] {
  try {
    const read = (key: string): KeyRecord[] => {
      try {
        const parsed = JSON.parse(localStorage.getItem(key) ?? "[]");
        return Array.isArray(parsed) ? parsed : [];
      } catch { return []; }
    };
    const parsed = [
      ...read(STORAGE_KEY).filter(k => !k?.provider || k.provider === "opencode"),
      ...read(DIRECT_KEY).filter(k => k?.provider && k.provider !== "opencode"),
    ];
    const keys = parsed.filter((k) => typeof k?.secret === "string" && k.secret
      && (k.provider === undefined || PROVIDERS.some(p => p.id === k.provider)));
    if (!keys.some(k => !k.id || "cost" in k || "allowance" in k)) return keys;
    const migrated = keys.map(k => {
      const { cost, allowance, ...record } = k as KeyRecord & { cost?: unknown; allowance?: unknown };
      return { ...record, id: k.id || crypto.randomUUID() };
    });
    saveKeys(migrated);
    return migrated;
  } catch {
    return [];
  }
}

export function saveKeys(keys: KeyRecord[]): boolean {
  try {
    const direct = keys.filter(k => k.provider && k.provider !== "opencode");
    if (direct.length || localStorage.getItem(DIRECT_KEY)) localStorage.setItem(DIRECT_KEY, JSON.stringify(direct));
    localStorage.setItem(STORAGE_KEY, JSON.stringify(keys.filter(k => !k.provider || k.provider === "opencode")));
    return true;
  } catch {
    return false;
  }
}

export function maskKey(secret: string): string {
  return secret.length > 8 ? "…" + secret.slice(-4) : "••••";
}

/** Next usable key index in a round-robin scan, or -1 when none is ready. */
export function pickKeyIndex(eligible: boolean[]): number {
  let ptr = 0;
  try {
    ptr = Number.parseInt(localStorage.getItem(PTR_KEY) || "0", 10);
  } catch { /* storage unavailable */ }
  if (!Number.isSafeInteger(ptr) || ptr < 0) ptr = 0;
  for (let n = 0; n < eligible.length; n++) {
    const i = (ptr + n) % eligible.length;
    if (eligible[i]) {
      try {
        localStorage.setItem(PTR_KEY, String(i + 1));
      } catch { /* storage unavailable */ }
      return i;
    }
  }
  return -1;
}

/** fetch that goes through the Tauri HTTP plugin on desktop (no CORS limits). */
export async function httpFetch(url: string, init?: RequestInit, provider?: ProviderId): Promise<Response> {
  if (!validEndpoint(url, provider)) throw new Error("Unexpected provider");
  if (isTauri()) {
    const { fetch: tauriFetch } = await import("@tauri-apps/plugin-http");
    return (await tauriFetch(url, { ...init, maxRedirections: 0, connectTimeout: 15000 })) as unknown as Response;
  }
  return fetch(url, { ...init, redirect: "error", credentials: "omit" });
}
