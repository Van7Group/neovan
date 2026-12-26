import type { PermissionMode } from "./access";
import { place } from "./remote.ts";

// Tasks that start by themselves in a new chat while the app is open.
export type When =
  | { kind: "interval"; minutes: number }
  | { kind: "daily" | "weekdays"; time: string }
  | { kind: "weekly"; time: string; day: number }
  | { kind: "once"; at: number }
  | { kind: "manual" };
export interface Run { at: number; sid?: string; problem?: string }
export interface Task {
  id: string;
  title: string;
  prompt: string;
  projectId: string;
  access: PermissionMode;
  on: boolean;
  when: When;
  // Everything planned up to this moment is done or no longer wanted.
  seen: number;
  runs: Run[];
}

export const TASKS_KEY = "neovan-tasks-v1";
export const KEEP_RUNS = 20;
export const INTERVALS = [15, 30, 60, 120, 240, 720];
const WEEK = 7 * 24 * 60 * 60_000;

// The planned moment on the day of `now` moved by some days, in local time.
function moment(when: Extract<When, { time: string }>, now: number, shift: number) {
  const [hours, minutes] = when.time.split(":").map(Number);
  const day = new Date(now);
  const date = new Date(day.getFullYear(), day.getMonth(), day.getDate() + shift, hours, minutes);
  const weekday = date.getDay();
  const fits = when.kind === "daily" || (when.kind === "weekdays" ? weekday > 0 && weekday < 6 : weekday === (when as { day: number }).day);
  return fits ? date.getTime() : undefined;
}

// The latest planned moment that has not run yet. Several missed ones count as one.
export function due(task: Task, now: number): number | undefined {
  const { when, seen } = task;
  if (!task.on || when.kind === "manual") return undefined;
  let last: number | undefined;
  if (when.kind === "once") last = when.at;
  else if (when.kind === "interval") {
    const step = when.minutes * 60_000;
    last = seen + Math.floor((now - seen) / step) * step;
  } else for (let shift = 0; shift >= -7 && last === undefined; shift--) {
    const at = moment(when, now, shift);
    if (at !== undefined && at <= now) last = at;
  }
  return last !== undefined && last <= now && last > seen && now - last < WEEK ? last : undefined;
}

// What became of a single start whose time has passed. It never says "done" about one that did not happen.
export function pastOnce(task: Task, now: number): "done" | "missed" | undefined {
  if (task.when.kind !== "once" || task.when.at > now || due(task, now) !== undefined) return undefined;
  const { at } = task.when;
  return task.runs.some(run => run.sid && run.at >= at) ? "done" : "missed";
}

// Only a new time has to be in the future. The text of an old task can be changed as it is.
export const lateOnce = (task: Task, when: When, now: number) => when.kind === "once" && !(when.at > now)
  && !(task.seen && JSON.stringify(task.when) === JSON.stringify(when));

export function nextRun(task: Task, now: number): number | undefined {
  const { when, seen } = task;
  if (when.kind === "manual") return undefined;
  if (when.kind === "once") return when.at > now ? when.at : undefined;
  if (when.kind === "interval") {
    const step = when.minutes * 60_000;
    return seen + (Math.max(0, Math.floor((now - seen) / step)) + 1) * step;
  }
  for (let shift = 0; shift <= 7; shift++) {
    const at = moment(when, now, shift);
    if (at !== undefined && at > now) return at;
  }
  return undefined;
}

// A task switched off stays off, and a new text does not drop a start that was missed.
// Another time is a new plan that counts from now. One set again for once is meant to run.
export function edited(task: Task, change: Pick<Task, "title" | "prompt" | "projectId" | "access" | "when">, now = Date.now()): Task {
  const moved = !task.seen || JSON.stringify(task.when) !== JSON.stringify(change.when);
  return { ...task, ...change, on: task.on || (moved && change.when.kind === "once"), seen: moved ? now : task.seen };
}

// `slot` is the planned moment. A start by hand has none and leaves the plan as it is.
export function afterRun(task: Task, run: Run, slot?: number): Task {
  return { ...task, runs: [run, ...task.runs].slice(0, 100),
    ...(slot !== undefined && { seen: slot, on: task.on && task.when.kind !== "once" }) };
}

// Chats of old runs would fill the storage. One the user has answered in stays.
export function oldChats(task: Task, messages: (sid: string) => number): string[] {
  return task.runs.slice(KEEP_RUNS).flatMap(run => run.sid && messages(run.sid) <= 2 ? [run.sid] : []).reverse();
}

// Full access on a server is confirmed for each chat, and nobody is there to confirm it.
export const taskAccess = (access: PermissionMode, root?: string): PermissionMode =>
  access === "autoaccept" && place(root) ? "edits" : access;

function validWhen(when: When): boolean {
  switch (when?.kind) {
    case "manual": return true;
    case "once": return Number.isSafeInteger(when.at);
    case "interval": return INTERVALS.includes(when.minutes);
    case "weekly": if (!Number.isInteger(when.day) || when.day < 0 || when.day > 6) return false; // falls through
    case "daily": case "weekdays": return /^([01]\d|2[0-3]):[0-5]\d$/.test(when.time);
    default: return false;
  }
}

export const validTask = (t: Task) => !!t && [t.id, t.title, t.prompt, t.projectId].every(v => typeof v === "string" && !!v.trim()) &&
  ["prompt", "edits", "autoaccept"].includes(t.access) && typeof t.on === "boolean" && Number.isSafeInteger(t.seen) &&
  Array.isArray(t.runs) && validWhen(t.when);

// Something is saved that will not come back. The caller keeps it before saving over it.
export function damagedTasks(raw: string | null): boolean {
  if (!raw) return false;
  try {
    const all = JSON.parse(raw);
    return !Array.isArray(all) || all.some(task => !validTask(task));
  } catch { return true; }
}

export function readTasks(raw: string | null): Task[] {
  try {
    const all = JSON.parse(raw ?? "[]") as Task[];
    const seen = new Set<string>();
    return all.filter(t => validTask(t) && !seen.has(t.id) && !!seen.add(t.id))
      .map(t => ({ ...t, runs: t.runs.filter(r => Number.isSafeInteger(r?.at)).slice(0, 100) }));
  } catch { return []; }
}
