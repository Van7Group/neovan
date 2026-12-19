import { isTauri } from "./updates";

// Provider API keys entered by the user in Settings. They live only in this
// device's local storage (profile of the installed app / browser) and are
// never sent anywhere except to the provider itself.

export interface KeyRecord {
  secret: string;
  addedAt: number;
  requests: number;
  cooldownUntil: number;
  disabled: boolean;
  lastStatus?: number;
}

const STORAGE_KEY = "neovan.keys.opencode.v1";
const PTR_KEY = "neovan.keys.opencode.ptr";

export const OPENCODE_BASE_URL = "https://opencode.ai/inference/openai/v1";

export function loadKeys(): KeyRecord[] {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as KeyRecord[];
    return Array.isArray(parsed) ? parsed.filter((k) => typeof k?.secret === "string") : [];
  } catch {
    return [];
  }
}

export function saveKeys(keys: KeyRecord[]): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(keys));
  } catch {
    // storage full/unavailable — keys stay in memory for this session only
  }
}

export function maskKey(secret: string): string {
  return "…" + secret.slice(-4);
}

/** Next usable key index in a round-robin scan, or -1 when none is ready. */
export function pickKeyIndex(keys: KeyRecord[]): number {
  if (!keys.length) return -1;
  let ptr = Number.parseInt(localStorage.getItem(PTR_KEY) || "0", 10);
  if (!Number.isFinite(ptr) || ptr < 0) ptr = 0;
  const now = Date.now();
  for (let n = 0; n < keys.length; n++) {
    const i = (ptr + n) % keys.length;
    const k = keys[i];
    if (!k.disabled && k.cooldownUntil <= now) {
      try {
        localStorage.setItem(PTR_KEY, String(i + 1));
      } catch {
        // ignore
      }
      return i;
    }
  }
  return -1;
}

/** fetch that goes through the Tauri HTTP plugin on desktop (no CORS limits). */
export async function httpFetch(url: string, init?: RequestInit): Promise<Response> {
  if (isTauri()) {
    const { fetch: tauriFetch } = await import("@tauri-apps/plugin-http");
    return (await tauriFetch(url, init)) as unknown as Response;
  }
  return fetch(url, init);
}
