import type { StepKind } from "./localOpenCode.ts";
import type { Outcome } from "./providerStore.ts";

// What happened during one reply and how long each part took. Parts follow one another:
// a part lasts until the next one. Notes and the ending take no time.
export type Ending = "ok" | "stopped" | "limited" | "stalled" | "failed";
export type Part = StepKind | "model" | "engine" | "you";
export type LineKind = Part | "route" | "cut" | Ending;
export interface Line { at: number; kind: LineKind; text: string }
export interface Journal { startedAt: number; lines: Line[] }

const LINES = 500, TEXT = 200;
const NOTES: LineKind[] = ["route", "cut", "ok", "stopped", "limited", "stalled", "failed"];

export const ending = (outcome: Outcome): Ending => outcome === "ok" ? "ok" : outcome === "cancelled" ? "stopped"
  : outcome === "stalled" ? "stalled" : outcome === 429 || typeof outcome === "object" ? "limited" : "failed";

export function recorder(save: (journal: Journal) => void, now = Date.now) {
  const startedAt = now();
  const journal: Journal = { startedAt, lines: [{ at: 0, kind: "model", text: "" }] };
  let part: { kind: Part; text: string } = { kind: "model", text: "" };
  let waiting = 0, closed = false;
  const add = (kind: LineKind, text: string, last = false) => {
    if (closed || (journal.lines.length >= LINES && !last)) return;
    journal.lines.push({ at: now() - startedAt, kind, text: text.replace(/\s+/g, " ").trim().slice(0, TEXT) });
    save(journal);
  };
  const phase = (kind: Part, text = "") => {
    if (part.kind === kind && part.text === text) return;
    part = { kind, text };
    // The user is still being asked. The new part is shown once they have answered.
    if (!waiting) add(kind, text);
  };
  return {
    phase,
    note: (kind: "route" | "cut", text: string) => add(kind, text),
    waitUser(text: string) {
      waiting++;
      add("you", text);
      return () => { if (--waiting === 0) add(part.kind, part.text); };
    },
    end(kind: Ending, text: string) { add(kind, text, true); closed = true; },
  };
}

export function rows(journal: Journal, now = Date.now()) {
  const timed = journal.lines.map(line => !NOTES.includes(line.kind) || isEnding(line.kind));
  return journal.lines.map((line, i) => {
    if (NOTES.includes(line.kind)) return { ...line, took: 0 };
    const next = journal.lines.findIndex((_, j) => j > i && timed[j]);
    return { ...line, took: Math.max(0, (next < 0 ? now - journal.startedAt : journal.lines[next].at) - line.at) };
  });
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
