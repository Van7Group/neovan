import rows from "../data/providers.json";
import { FREE_PROVIDERS, isFree } from "../data/freeProviders";

export interface ProviderInfo { id: string; name: string; docs: string; local: boolean }

export const PROVIDER_LIST: ProviderInfo[] = (rows as [string, string, string, number?][])
  .map(([id, name, docs, local]) => ({ id, name, docs, local: local === 1 }));
const byId = new Map(PROVIDER_LIST.map(p => [p.id, p]));
const LOCAL = new Set(PROVIDER_LIST.filter(p => p.local).map(p => p.id));

export const providerInfo = (id: string): ProviderInfo => byId.get(id) ?? { id, name: id, docs: "", local: false };
export const freeModel = (id: string) => isFree(id, LOCAL);

// Exact and leading matches first, so "groq" is not lost among resellers.
export function findProviders(query: string, limit = 8) {
  const q = query.trim().toLowerCase();
  if (!q) return [];
  const rank = (p: ProviderInfo) => {
    const name = p.name.toLowerCase();
    return p.id === q || name === q ? 0 : name.startsWith(q) || p.id.startsWith(q) ? 1 : name.includes(q) || p.id.includes(q) ? 2 : 3;
  };
  return PROVIDER_LIST.map(p => ({ p, r: rank(p) })).filter(x => x.r < 3)
    .sort((a, b) => a.r - b.r || a.p.name.localeCompare(b.p.name)).slice(0, limit).map(x => x.p);
}
export { FREE_PROVIDERS };
