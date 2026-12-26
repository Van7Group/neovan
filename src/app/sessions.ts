import { readAway } from "./away.ts";
import type { Block, ProjectItem } from "../types";
import { MAX_JOBS, type Job, type Progress } from "./orchestrator.ts";
import { readQuotes, type Quote } from "./quotes.ts";
import { readChanges } from "./diff.ts";
import { readFileNames, readImages } from "./attachments.ts";
import { readCheck, readCheckResult } from "./check.ts";

export const SESSION_KEY = "neovan-sessions-v1";

export interface Workspace {
  runs: TeamRun[];
  projects: ProjectItem[];
  activeProjectId: string;
  activeSessionId: string;
  blocksBySession: Record<string, Block[]>;
  drafts: Record<string, string>;
  quoteDrafts?: Record<string, Quote[]>;
}

// Only discard untouched sample sessions from older installations.
const samples = new Map([
  ["welcome", "Welcome"], ["login-bug", "Fix the login bug"],
  ["landing", "Redesign the landing page"], ["report", "Automate the daily report"],
  ["cleanup", "Clean up old files"],
]);

// Something is saved, but not a workspace. The caller keeps it before saving over it.
export function damaged(raw: string | null): boolean {
  if (!raw) return false;
  try {
    const saved = JSON.parse(raw);
    return !Array.isArray(saved?.projects) || (!saved.projects.length && rescued(saved).length > 0);
  }
  catch { return true; }
}

// Without its list of projects a workspace still has the chats. They come back in one project.
function rescued(saved: Workspace): ProjectItem[] {
  const all = saved.blocksBySession;
  if (!all || typeof all !== "object") return [];
  const sessions = Object.entries(all).flatMap(([id, blocks]) => {
    if (!Array.isArray(blocks) || !blocks.length) return [];
    const asked = blocks.find(b => b?.type === "user" && typeof b.text === "string" && b.text.trim());
    const title = asked && "text" in asked ? asked.text.trim().split("\n")[0].slice(0, 60) : id.slice(0, 8);
    return [{ id, title, letter: "R" }];
  });
  return sessions.length ? [{ id: "rescued", name: "NeoVan", dot: "#4f83cc", icon: "folder", sessions }] : [];
}

// Fields of a reply that name records elsewhere. A wrong type there must not break the page.
function plain<T extends object>(reply: T): T {
  const copy = { ...reply } as Record<string, unknown>;
  for (const key of ["journal", "undo", "by", "swap", "review"]) if (key in copy && typeof copy[key] !== "string") delete copy[key];
  if ("shots" in copy) copy.shots = Array.isArray(copy.shots) ? copy.shots.filter(id => typeof id === "string") : [];
  return copy as T;
}

// Entries of chats that still exist. The same object when nothing has to go.
export function onlyChats<T>(map: Record<string, T>, ids: Set<string>): Record<string, T> {
  const kept = Object.entries(map).filter(([sid]) => ids.has(sid));
  return kept.length === Object.keys(map).length ? map : Object.fromEntries(kept);
}

export function restoreWorkspace(raw: string | null): Workspace {
  const empty: Workspace = {
    runs: [], projects: [], activeProjectId: "", activeSessionId: "unsaved", blocksBySession: {}, drafts: {},
  };
  if (!raw) return empty;
  try {
    const saved = JSON.parse(raw) as Workspace;
    const projects: ProjectItem[] = [];
    const blocksBySession: Workspace["blocksBySession"] = {};
    const drafts: Workspace["drafts"] = {};
    const quoteDrafts: Record<string, Quote[]> = {};
    const seen = new Set<string>();
    for (const p of Array.isArray(saved.projects) && saved.projects.length ? saved.projects : rescued(saved)) {
      if (!p?.id || typeof p.id !== "string" || typeof p.name !== "string" || !Array.isArray(p.sessions)) continue;
      const sessions: ProjectItem["sessions"] = [];
      for (const s of p.sessions) {
        if (typeof s?.id !== "string" || !s.id || s.id in Object.prototype || seen.has(s.id)
          || typeof s.title !== "string" || typeof s.letter !== "string") continue;
        const messages = saved.blocksBySession?.[s.id];
        const draft = saved.drafts?.[s.id];
        const quotes = readQuotes(saved.quoteDrafts?.[s.id]);
        if (quotes.length) quoteDrafts[s.id] = quotes;
        const blocks: Block[] = [];
        if (Array.isArray(messages)) for (const m of messages) {
          if (!m || (m.type !== "user" && m.type !== "assistant") || typeof m.text !== "string") continue;
          const away = m.type === "assistant" ? readAway(m.away) : undefined;
          if (m.type === "assistant") {
            blocks.push({ ...plain(m), ...(!m.text && !away && { cut: true }), ...("away" in m && { away }), ...("changes" in m && { changes: readChanges(m.changes) }), ...("check" in m && { check: readCheckResult(m.check) }) });
          } else if (m.type === "user") {
            const refs = readQuotes(m.quotes);
            const images = readImages(m.images);
            const files = readFileNames(m.files);
            if (refs.length || m.text || images || files) blocks.push({ type: "user", text: m.text, ...(refs.length && { quotes: refs }), ...(images && { images }),
              ...(files && { files }), ...(files && typeof m.attached === "string" && { attached: m.attached }) });
          }
        }
        if (!blocks.length && !draft && !quotes.length && samples.get(s.id) === s.title) continue;
        if (blocks.length) blocksBySession[s.id] = blocks;
        if (typeof draft === "string" && draft) drafts[s.id] = draft;
        sessions.push(s);
        seen.add(s.id);
      }
      // The palette used to offer two nearly identical blues.
      if (sessions.length) projects.push({ ...p, ...("check" in p && { check: readCheck(p.check) }), dot: p.dot === "#5c8de0" ? "#4f83cc" : p.dot, sessions });
    }
    if (!projects.length) return empty;
    const active = projects.find(p => p.id === saved.activeProjectId) ?? projects[0];
    const session = active.sessions.find(s => s.id === saved.activeSessionId) ?? active.sessions[0];
    return { projects, runs: restoreRuns(saved.runs, seen), activeProjectId: active.id, activeSessionId: session.id, blocksBySession, drafts, quoteDrafts };
  } catch {
    return empty;
  }
}

export interface TeamRun {
  id: string;
  sid: string;
  // Index of the reply this run belongs to.
  at?: number;
  startedAt: number;
  title: string;
  phase: Progress["phase"] | "interrupted";
  jobs: Job[];
}

// Newest first. A progress update replaces the existing snapshot, never a chat message.
export function recordRun(previous: TeamRun[], run: TeamRun): TeamRun[] {
  let count = 0;
  return [run, ...previous.filter(r => r.id !== run.id && (r.sid !== run.sid || ++count < 10))].slice(0, 50);
}

function restoreJob(job: Job): Job | undefined {
  if (!job || typeof job.title !== "string" || typeof job.task !== "string" ||
      !["edit", "explore"].includes(job.kind) ||
      !["queued", "running", "done", "failed", "cancelled"].includes(job.status) ||
      !Array.isArray(job.files) || job.files.length > 10 ||
      !job.files.every(path => typeof path === "string" && path.length <= 200)) return;
  return {
    title: job.title.slice(0, 120), task: job.task.slice(0, 3000), kind: job.kind,
    files: job.files, report: typeof job.report === "string" ? job.report.slice(0, 6020) : undefined,
    ...(typeof job.model === "string" && { model: job.model.slice(0, 200) }),
    ...(typeof job.log === "string" && { log: job.log.slice(-8000) }), ...(readChanges(job.changes) && { changes: readChanges(job.changes) }),
    status: job.status === "running" || job.status === "queued" ? "cancelled" : job.status,
  };
}

function restoreRuns(runs: TeamRun[] | undefined, sessions: Set<string>) {
  let result: TeamRun[] = [];
  if (!Array.isArray(runs)) return result;
  for (const r of runs.slice(0, 50).reverse()) {
    if (!r || !sessions.has(r.sid) || typeof r.id !== "string" || !r.id || r.id.length > 100 ||
        typeof r.title !== "string" || !Number.isSafeInteger(r.startedAt) || r.startedAt < 0 ||
        r.startedAt > 8640000000000000 || !Array.isArray(r.jobs) || r.jobs.length > MAX_JOBS ||
        !["planning", "exploring", "reviewing", "done", "failed", "cancelled", "interrupted"].includes(r.phase)) continue;
    const jobs = r.jobs.map(restoreJob);
    if (!jobs.every((j): j is Job => !!j)) continue;
    const phase = ["planning", "exploring", "reviewing"].includes(r.phase) ? "interrupted" : r.phase;
    result = recordRun(result, { id: r.id, sid: r.sid, ...(Number.isSafeInteger(r.at) && { at: r.at }), title: r.title.slice(0, 100), startedAt: r.startedAt, phase, jobs });
  }
  return result;
}

const LONG = 4000;
const cut = (text: string, size: number) => text.length > size ? text.slice(0, size) + "\n…" : text;
const lighter: ((block: Block) => Block)[] = [
  // What takes the most room and is needed the least goes first.
  b => b.type === "assistant" && b.changes ? { ...b, changes: b.changes.map(c => ({ ...c, lines: [], cut: true })) } : b,
  b => b.type === "user" && b.images ? (({ images, ...rest }) => rest)(b) : b,
  b => "text" in b && b.text.length > LONG ? { ...b, text: cut(b.text, LONG) } : b,
];

// What to save instead, smaller each time: fewer reports, then lighter old chats, the open chat last.
function* smaller(workspace: Workspace): Generator<Workspace> {
  let ws = workspace;
  while (ws.runs.length) yield ws = { ...ws, runs: ws.runs.slice(0, Math.floor(ws.runs.length / 2)) };
  const old = ws.projects.flatMap(p => p.sessions.map(s => s.id)).filter(id => id !== ws.activeSessionId && ws.blocksBySession[id]);
  const trim = (ids: string[], how: (block: Block) => Block, keep = 0) => {
    const blocksBySession = { ...ws.blocksBySession };
    for (const id of ids) blocksBySession[id] = blocksBySession[id]?.map((b, i, all) => i < all.length - keep ? how(b) : b) ?? [];
    return ws = { ...ws, blocksBySession };
  };
  for (const how of lighter) for (const part of old.length > 1 ? [old.slice(0, Math.ceil(old.length / 2)), old] : [old]) if (part.length) yield trim(part, how);
  if (ws.blocksBySession[ws.activeSessionId]) {
    for (const how of lighter) yield trim([ws.activeSessionId], how, 1);
    // One message can fill the storage alone. Its beginning is better than nothing saved at all.
    yield trim([ws.activeSessionId], lighter[0]);
    yield trim([ws.activeSessionId], lighter[1]);
    for (const size of [200_000, 20_000]) yield trim([ws.activeSessionId], b => "text" in b ? { ...b, text: cut(b.text, size) } : b);
  }
  const long = 100_000;
  yield ws = { ...ws, drafts: Object.fromEntries(Object.entries(ws.drafts).map(([id, text]) => [id, cut(text, long)])),
    quoteDrafts: Object.fromEntries(Object.entries(ws.quoteDrafts ?? {}).map(([id, all]) => [id, all.map(q => ({ ...q, text: cut(q.text, long), comment: cut(q.comment, long) }))])) };
}

// Returns what was saved: the same object, or a lighter one if the WebView quota is exhausted.
export function saveWorkspace(workspace: Workspace, storage: Pick<Storage, "setItem">): Workspace {
  const full = (error: unknown) => error instanceof Error && error.name === "QuotaExceededError";
  const save = (ws: Workspace) => { storage.setItem(SESSION_KEY, JSON.stringify(ws)); return ws; };
  try { return save(workspace); }
  catch (error) {
    let last = error;
    if (full(error)) for (const ws of smaller(workspace)) {
      try { return save(ws); }
      catch (again) { last = again; if (!full(again)) break; }
    }
    throw last;
  }
}

export function removeProject(workspace: Workspace, id: string): Workspace {
  const target = workspace.projects.find(project => project.id === id);
  if (!target) return workspace;
  const projects = workspace.projects.filter(project => project.id !== id);
  const sessions = new Set(target.sessions.map(session => session.id));
  const drafts = { ...workspace.drafts };
  const quoteDrafts = { ...workspace.quoteDrafts };
  const blocksBySession = { ...workspace.blocksBySession };
  for (const sid of sessions) {
    delete drafts[sid];
    delete quoteDrafts[sid];
    delete blocksBySession[sid];
  }
  const active = workspace.activeProjectId === id;
  return { projects, drafts, quoteDrafts, blocksBySession, runs: workspace.runs.filter(run => !sessions.has(run.sid)),
    activeProjectId: active ? projects[0]?.id ?? "" : workspace.activeProjectId,
    activeSessionId: active ? projects[0]?.sessions[0]?.id ?? "unsaved" : workspace.activeSessionId };
}

// Immutably remove one message from a session's send queue. The session entry
// is dropped when its queue becomes empty; other sessions and an out-of-range
// index are left untouched.
export function removeQueued<T>(queued: Record<string, T[]>, sid: string, index: number): Record<string, T[]> {
  const list = queued[sid];
  if (!list || index < 0 || index >= list.length) return queued;
  const next = list.filter((_, i) => i !== index);
  const copy = { ...queued };
  if (next.length) copy[sid] = next; else delete copy[sid];
  return copy;
}

// Swap a waiting message with the one before it.
export function raiseQueued<T>(queued: Record<string, T[]>, sid: string, index: number): Record<string, T[]> {
  const list = queued[sid];
  if (!list || index < 1 || index >= list.length) return queued;
  const next = [...list];
  [next[index - 1], next[index]] = [next[index], next[index - 1]];
  return { ...queued, [sid]: next };
}

// Chats whose first waiting message can go now, the open one first.
export function readyQueues(queued: Record<string, unknown[]>, working: (sid: string) => boolean, open: string): string[] {
  return Object.keys(queued).filter(sid => queued[sid].length && !working(sid)).sort((a, b) => Number(b === open) - Number(a === open));
}

// Walk the sent-message history in the composer. `history` is oldest-first;
// `index` is how many steps back from the live draft (0 = the draft itself,
// 1 = the newest sent message, ... up to history.length = the oldest).
// Returns the new index and the text to show, or null at either end.
export function navigateHistory(history: string[], index: number, dir: "up" | "down", live: string):
  { index: number; text: string } | null {
  if (dir === "up") {
    if (index >= history.length) return null;
    const next = index + 1;
    return { index: next, text: history[history.length - next] };
  }
  if (index <= 0) return null;
  const next = index - 1;
  return { index: next, text: next === 0 ? live : history[history.length - next] };
}

// Lowercased searchable text of a chat: every message body, plus the quoted
// text and comments of selection replies. Used to find a chat by what was said,
// not just its title.
// A chat is a new array after every change, so only a changed one is read again.
const searched = new WeakMap<Block[], string>();
export function chatSearchText(blocks: Block[] | undefined): string {
  if (!blocks) return "";
  const known = searched.get(blocks);
  if (known !== undefined) return known;
  const parts: string[] = [];
  for (const b of blocks) {
    if ("text" in b && b.text) parts.push(b.text);
    if (b.type === "user" && b.quotes) for (const q of b.quotes) parts.push(q.text, q.comment);
  }
  const text = parts.join(" ").toLowerCase();
  searched.set(blocks, text);
  return text;
}

// The start of another talk from this place. After a reply the talk goes on from it, from the
// user's own message it starts before it, with the message in the box to be changed.
export function branchAt(blocks: Block[], index: number): { blocks: Block[]; draft: string; quotes?: Quote[]; images?: string[]; attached?: string } | undefined {
  const from = blocks[index];
  if (from?.type !== "user" && from?.type !== "assistant") return;
  const kept = blocks.slice(0, from.type === "user" ? index : index + 1).map((b): Block =>
    b.type === "assistant" ? { type: "assistant", text: b.text, ...(b.changes && { changes: b.changes }), ...(b.check && { check: b.check }), ...(b.review && { review: b.review }) } : b);
  return from.type === "assistant" ? { blocks: kept, draft: "" }
    : { blocks: kept, draft: from.text, ...(from.quotes && { quotes: from.quotes }), ...(from.images && { images: from.images }), ...(from.attached && { attached: from.attached }) };
}
