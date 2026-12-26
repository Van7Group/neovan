import { PROVIDERS, validEndpoint, type ProviderId, type Rate } from "./provider";
import { isTauri } from "./updates";

// Provider API keys used directly, without the bundled engine. They live in the local storage
// of this device. The desktop app moves keys the engine can use to Windows Credential Manager
// (moveKeys.ts). They are sent to the provider only.

export type ModelPause = { name: string; until: number; estimated?: boolean; free?: boolean; clientHint?: boolean;
  // Set when the limit came after the model had already written or done something.
  partial?: boolean;
  // How many other keys of the same provider can take the request over at once.
  another?: number };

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

// OpenCode is reached only through the bundled ACP engine. Direct OpenCode keys from
// earlier builds are discarded: they were rate limited for third-party clients.
const LEGACY_KEYS = ["neovan.keys.opencode.v1", "neovan.keys.opencode.ptr"];
const PTR_KEY = "neovan.keys.direct.ptr";
const DIRECT_KEY = "neovan.keys.direct.v1";

export function loadKeys(): KeyRecord[] {
  try {
    const read = (key: string): KeyRecord[] => {
      try {
        const parsed = JSON.parse(localStorage.getItem(key) ?? "[]");
        return Array.isArray(parsed) ? parsed : [];
      } catch { return []; }
    };
    for (const key of LEGACY_KEYS) localStorage.removeItem(key);
    const parsed = read(DIRECT_KEY).filter(k => k?.provider && k.provider !== "opencode");
    const keys = parsed.filter((k) => typeof k?.secret === "string" && k.secret
      && PROVIDERS.some(p => p.id === k.provider));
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
    localStorage.setItem(DIRECT_KEY, JSON.stringify(keys.filter(k => k.provider && k.provider !== "opencode")));
    return true;
  } catch {
    return false;
  }
}

export function maskKey(secret: string): string {
  return secret.length > 8 ? "…" + secret.slice(-4) : "••••";
}

/** Remember which key a request actually used, so the next one starts after it. */
export function rememberKey(id: string) {
  try {
    localStorage.setItem(PTR_KEY, id);
  } catch { /* storage unavailable */ }
}

/** Ready keys in the order to try them: round and round, from the one after the key used last. */
export function keyOrder(all: string[], ready: (id: string) => boolean): string[] {
  let last = "";
  try {
    last = localStorage.getItem(PTR_KEY) ?? "";
  } catch { /* storage unavailable */ }
  const from = all.indexOf(last) + 1;
  return [...all.slice(from), ...all.slice(0, from)].filter(ready);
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
