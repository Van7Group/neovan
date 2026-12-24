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
    for (const p of saved.projects) {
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
          if (m.type === "assistant" && (m.text || away)) {
            blocks.push({ ...m, ...("away" in m && { away }), ...("changes" in m && { changes: readChanges(m.changes) }), ...("check" in m && { check: readCheckResult(m.check) }) });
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

// Prefer messages and drafts over older reports if the WebView quota is exhausted.
export function saveWorkspace(workspace: Workspace, storage: Pick<Storage, "setItem">) {
  let runs = workspace.runs;
  for (;;) {
    try {
      storage.setItem(SESSION_KEY, JSON.stringify({ ...workspace, runs }));
      return runs;
    } catch (error) {
      if (!(error instanceof Error) || error.name !== "QuotaExceededError" || !runs.length) throw error;
      runs = runs.slice(0, Math.floor(runs.length / 2));
    }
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
export function chatSearchText(blocks: Block[] | undefined): string {
  if (!blocks) return "";
  const parts: string[] = [];
  for (const b of blocks) {
    if ("text" in b && b.text) parts.push(b.text);
    if (b.type === "user" && b.quotes) for (const q of b.quotes) parts.push(q.text, q.comment);
  }
  return parts.join(" ").toLowerCase();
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
