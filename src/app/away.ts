import { changeLog, type FileChange } from "./diff.ts";
import { type Ending, type Journal, recorder } from "./journal.ts";
import { describeStep, type Step } from "./localOpenCode.ts";
import { place } from "./remote.ts";
import type { Snapshot } from "./undo.ts";

// A task that goes on at the server while this computer is off. The server writes down what
// happens (src-tauri/src/away.py). The app reads it from the start and builds the reply from it.
// `model` is the chosen one, `on` means the server has begun, `stop` that it still has to be told to stop.
export interface Away { run: string; root: string; at: number; hours: number; model: string; on?: boolean; stop?: boolean }
export interface AwayPart { lines: string; next: number; alive: boolean }

type AwayEvent = { at: number; text?: string; model?: string; cut?: string; until?: number; limit?: number; end?: string;
  step?: string; kind?: string; name?: string; target?: string; finished?: string; ok?: boolean; files?: { path: string; before: string | null | false; after: string | null | false }[] };

export const AWAY_HOURS = [1, 3, 8];

export function readAway(value: unknown): Away | undefined {
  const away = value as Away | undefined;
  return away && typeof away.run === "string" && !!place(away.root) && Number.isFinite(away.at) && Number.isFinite(away.hours) && typeof away.model === "string" ? away : undefined;
}

const ENDING: Record<string, Ending> = { ok: "ok", stopped: "stopped", time: "stopped", limit: "limited" };
export const awayEnding = (end?: string): Ending => ENDING[end ?? ""] ?? "failed";

export function awayReply(root: string, limitText: (until: number) => string) {
  const log = changeLog(root), files = new Map<string, Snapshot>(), steps = new Map<string, Step>(), limits = new Map<string, number>();
  let clock = 0, work: ReturnType<typeof recorder> | undefined;
  const state = { text: "", model: undefined as string | undefined, limits, step: undefined as Step | undefined, wait: undefined as number | undefined,
    changes: [] as FileChange[], files: [] as Snapshot[], end: undefined as string | undefined, journal: undefined as Journal | undefined };
  const show = () => { state.step = [...steps.values()].at(-1); work!.phase(state.step?.kind ?? "model", state.step?.text, state.step?.id); };
  const take = (event: AwayEvent) => {
    clock = event.at;
    work ??= recorder(journal => { state.journal = journal; }, () => clock);
    if (event.text) state.text += event.text;
    if (event.model) { state.model = event.model; state.wait = undefined; work.note("route", event.model); show(); }
    if (event.cut) {
      steps.clear();
      show();
      if (event.cut === "limit" && state.model && event.until) limits.set(state.model, event.until);
      work.note("cut", event.cut === "limit" && event.until ? limitText(event.until) : event.cut);
    }
    if (event.limit) { state.wait = event.limit; work.phase("limit", limitText(event.limit)); }
    if (event.step) { steps.set(event.step, { ...describeStep({ kind: event.kind ?? "", name: event.name ?? "", target: event.target ?? "" }), id: event.step }); show(); }
    if (event.finished) {
      if (steps.delete(event.finished)) show();
      if (event.name) state.text += (state.text && !state.text.endsWith("\n") ? "\n" : "") + (event.ok ? "✓ " : "✗ ") + event.name + "\n";
      for (const { path, before, after } of event.files ?? []) {
        const old = files.get(path), blocked = before === false || after === false || old?.blocked || (!!old && old.after !== before);
        files.set(path, { path, before: old ? old.before : before || (before === "" ? "" : null), after: after === false ? null : after, ...(blocked && { blocked: true }) });
        if (before !== false && after !== false) state.changes = log(path, before ?? "", after ?? "");
      }
      state.files = [...files.values()].filter(f => f.blocked || f.before !== f.after);
    }
    if (event.end) { state.end = event.end; steps.clear(); state.step = undefined; work.end(awayEnding(event.end), ""); }
  };
  return {
    state,
    add(lines: string) {
      for (const line of lines.split("\n")) {
        if (!line) continue;
        let event: AwayEvent;
        try { event = JSON.parse(line) as AwayEvent; } catch { continue; }
        if (event && Number.isFinite(event.at)) take(event);
      }
      return state;
    },
  };
}
