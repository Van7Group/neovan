import type { StepKind } from "./localOpenCode.ts";
import type { Outcome } from "./providerStore.ts";

// What happened during one reply and how long each part took. Parts follow one another:
// a part lasts until the next one. Notes and the ending take no time.
export type Ending = "ok" | "stopped" | "limited" | "stalled" | "failed";
export type Part = StepKind | "model" | "engine" | "you";
export type LineKind = Part | "route" | "cut" | Ending;
export interface Line { at: number; kind: LineKind; text: string }
export interface Journal { startedAt: number; lines: Line[] }

const LINES = 2000, TEXT = 200;
const NOTES: LineKind[] = ["route", "cut", "ok", "stopped", "limited", "stalled", "failed"];

export const ending = (outcome: Outcome): Ending => outcome === "ok" ? "ok" : outcome === "cancelled" ? "stopped"
  : outcome === "stalled" ? "stalled" : outcome === 429 || typeof outcome === "object" ? "limited" : "failed";

export function recorder(save: (journal: Journal) => void, now = Date.now) {
  const startedAt = now();
  const journal: Journal = { startedAt, lines: [{ at: 0, kind: "model", text: "" }] };
  let part: { kind: Part; text: string; id?: string } = { kind: "model", text: "" };
  // Actions can run at the same time. Each has one line, found here by its id.
  const lineOf = new Map<string, Line>();
  const clean = (text: string) => text.replace(/\s+/g, " ").trim().slice(0, TEXT);
  let waiting = 0, closed = false;
  const add = (kind: LineKind, text: string, last = false) => {
    if (closed || (journal.lines.length >= LINES && !last)) return;
    journal.lines.push({ at: now() - startedAt, kind, text: clean(text) });
    save(journal);
  };
  const show = () => {
    const before = journal.lines.length;
    add(part.kind, part.text);
    if (part.id && journal.lines.length > before) lineOf.set(part.id, journal.lines[before]);
  };
  const phase = (kind: Part, text = "", id?: string) => {
    if (part.kind === kind && part.text === text && part.id === id) return;
    const line = part.id && id ? lineOf.get(id) : undefined;
    part = { kind, text, id };
    if (line && !closed) {
      // The same action again, maybe with more known about it.
      if (text && line.text !== clean(text)) { line.text = clean(text); save(journal); }
      return;
    }
    // The user is still being asked. The new part is shown once they have answered.
    if (!waiting) show();
  };
  return {
    phase,
    note: (kind: "route" | "cut", text: string) => add(kind, text),
    waitUser(text: string) {
      waiting++;
      add("you", text);
      return () => { if (--waiting === 0) show(); };
    },
    end(kind: Ending, text: string) { add(kind, text, true); closed = true; },
  };
}

export function rows(journal: Journal, now = Date.now()) {
  let next = now - journal.startedAt;
  return [...journal.lines].reverse().map(line => {
    const took = NOTES.includes(line.kind) ? 0 : Math.max(0, next - line.at);
    if (!NOTES.includes(line.kind) || isEnding(line.kind)) next = line.at;
    return { ...line, took };
  }).reverse();
}
const isEnding = (kind: LineKind) => ["ok", "stopped", "limited", "stalled", "failed"].includes(kind);

export function totals(journal: Journal, now = Date.now()) {
  const all = rows(journal, now), sum = (...kinds: LineKind[]) => all.reduce((n, r) => n + (kinds.includes(r.kind) ? r.took : 0), 0);
  return { all: all.reduce((n, r) => n + r.took, 0), model: sum("model", "busy"), you: sum("you"), limit: sum("limit") };
}

export function readJournal(value: unknown): Journal | undefined {
  const all = value as Journal | undefined;
  return all && Number.isFinite(all.startedAt) && Array.isArray(all.lines) && all.lines.length &&
    all.lines.every(l => l && Number.isFinite(l.at) && typeof l.kind === "string" && typeof l.text === "string") ? all : undefined;
}
