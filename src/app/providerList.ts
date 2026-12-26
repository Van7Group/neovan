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
export function findProviders(query: string) {
  const q = query.trim().toLowerCase();
  if (!q) return [];
  const rank = (p: ProviderInfo) => {
    const name = p.name.toLowerCase();
    return p.id === q || name === q ? 0 : name.startsWith(q) || p.id.startsWith(q) ? 1 : name.includes(q) || p.id.includes(q) ? 2 : 3;
  };
  return PROVIDER_LIST.map(p => ({ p, r: rank(p) })).filter(x => x.r < 3)
    .sort((a, b) => a.r - b.r || a.p.name.localeCompare(b.p.name)).map(x => x.p);
}
// Restore an explicit choice, but never replace a missing model with a paid one.
export function defaultLocalModel(
  models: { id: string; value: string; free?: boolean }[], saved?: string | null,
) {
  return models.find(m => m.value === saved)?.value
    ?? models.find(m => m.free && m.id === "opencode/muse-ember-1.1-free")?.value
    ?? models.find(m => m.free === true)?.value
    ?? "";
}

// The bundled engine serves every provider at once and names it at the start of the model ID.
const groupOf = (m: { id: string; value: string; provider: string }) =>
  m.value.startsWith("acp:") ? m.id.split("/")[0] : m.provider;

// Models of one provider stand together, in the order the providers first appear.
export function byProvider<M extends { id: string; value: string; provider: string }>(models: M[]): M[][] {
  const groups = new Map<string, M[]>();
  for (const m of models) {
    const group = groups.get(groupOf(m));
    if (group) group.push(m); else groups.set(groupOf(m), [m]);
  }
  return [...groups.values()];
}

// One list without the connected ones. Those with something free come first, the rest by name.
export function restProviders(connected: string[]): ProviderInfo[] {
  const offers = new Set(FREE_PROVIDERS.map(p => p.id));
  return [...FREE_PROVIDERS.map(p => providerInfo(p.id)),
    ...PROVIDER_LIST.filter(p => !offers.has(p.id)).sort((a, b) => a.name.localeCompare(b.name))]
    .filter(p => !connected.includes(p.id));
}

export { FREE_PROVIDERS };
