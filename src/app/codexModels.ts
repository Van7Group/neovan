// Models of the signed-in accounts, as Codex lists them. Each account has a list of its own.
export type CodexModel = { id: string; name: string; about?: string | null; standard?: boolean; effort?: string | null; efforts: string[] };

// "persistent" keeps a turn going on its own for hours, which a chat has no place for.
const LEVELS = ["low", "medium", "high", "xhigh", "max", "ultra"];

export function readModels(raw: unknown): CodexModel[] {
  if (!Array.isArray(raw)) return [];
  return raw.flatMap((row): CodexModel[] => {
    if (!row || typeof row.id !== "string" || !row.id) return [];
    return [{ id: row.id, name: typeof row.name === "string" && row.name ? row.name : row.id,
      about: typeof row.about === "string" ? row.about : undefined, standard: row.standard === true,
      effort: typeof row.effort === "string" ? row.effort : undefined,
      efforts: Array.isArray(row.efforts) ? LEVELS.filter(level => row.efforts.includes(level)) : [] }];
  });
}

export function savedModels(raw: string | null): Record<string, CodexModel[]> {
  try {
    return Object.fromEntries(Object.entries(JSON.parse(raw ?? "{}") as Record<string, unknown>)
      .map(([id, list]) => [id, readModels(list)] as const).filter(([id, list]) => /^[\w-]+$/.test(id) && list.length));
  } catch { return {}; }
}

// The chosen model, or the one Codex itself puts first when the account does not have it.
export const pickModel = (models: CodexModel[], id: string) =>
  models.find(m => m.id === id) ?? models.find(m => m.standard) ?? models[0];

// What a turn asks for. Another account may know neither the model nor the effort: then its own settings count.
export function turnModel(models: CodexModel[], id: string, effort: string): { model?: string; effort?: string } {
  const model = pickModel(models, id);
  return model ? { model: model.id, effort: model.efforts.includes(effort) ? effort : undefined } : {};
}
