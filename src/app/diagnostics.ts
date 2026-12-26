// The last failures of this run, kept in memory for the user to copy when asking for help.
// Codes, models and profiles only: no chat text, no answers of servers, no keys.
export interface Entry { at: number; kind: "model" | "engine" | "window"; code: string; model?: string; profile?: number }
const KEEP = 200;
const entries: Entry[] = [];

export function record(kind: Entry["kind"], code: string, model?: string, profile?: number) {
  entries.push({ at: Date.now(), kind, code: code.replace(/\s+/g, " ").slice(0, 300), model, profile });
  if (entries.length > KEEP) entries.splice(0, entries.length - KEEP);
}

// An error of the interface itself. Anything long enough to be a key is left out.
export function describe(error: unknown) {
  const text = error instanceof Error ? error.name + ": " + error.message : String(error);
  return text.replace(/[A-Za-z0-9_+/=-]{20,}/g, "[hidden]").slice(0, 200);
}

export function report(version: string) {
  return ["NeoVan " + version, typeof navigator === "undefined" ? "" : navigator.userAgent, ...entries.map(e =>
    [new Date(e.at).toISOString(), e.kind, e.code, e.model, e.profile !== undefined && "profile " + e.profile].filter(Boolean).join(" "))]
    .filter(Boolean).join("\n");
}
