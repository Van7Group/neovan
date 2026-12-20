import type { Block, ProjectItem } from "../types";

export const SESSION_KEY = "neovan-sessions-v1";

export interface Workspace {
  projects: ProjectItem[];
  activeProjectId: string;
  activeSessionId: string;
  blocksBySession: Record<string, Block[]>;
  drafts: Record<string, string>;
}

// Only discard untouched sample sessions from older installations.
const samples = new Map([
  ["welcome", "Welcome"], ["login-bug", "Fix the login bug"],
  ["landing", "Redesign the landing page"], ["report", "Automate the daily report"],
  ["cleanup", "Clean up old files"],
]);

export function restoreWorkspace(raw: string | null): Workspace {
  const empty: Workspace = {
    projects: [], activeProjectId: "", activeSessionId: "unsaved", blocksBySession: {}, drafts: {},
  };
  if (!raw) return empty;
  try {
    const saved = JSON.parse(raw) as Workspace;
    const projects: ProjectItem[] = [];
    const blocksBySession: Workspace["blocksBySession"] = {};
    const drafts: Workspace["drafts"] = {};
    const seen = new Set<string>();
    for (const p of saved.projects) {
      if (!p?.id || typeof p.id !== "string" || typeof p.name !== "string" || !Array.isArray(p.sessions)) continue;
      const sessions: ProjectItem["sessions"] = [];
      for (const s of p.sessions) {
        if (typeof s?.id !== "string" || !s.id || s.id in Object.prototype || seen.has(s.id)
          || typeof s.title !== "string" || typeof s.letter !== "string") continue;
        const messages = saved.blocksBySession?.[s.id];
        const draft = saved.drafts?.[s.id];
        const blocks = Array.isArray(messages) ? messages.filter(m =>
          (m?.type === "user" || m?.type === "assistant") && typeof m.text === "string" && m.text) : [];
        if (!blocks.length && !draft && samples.get(s.id) === s.title) continue;
        if (blocks.length) blocksBySession[s.id] = blocks;
        if (typeof draft === "string" && draft) drafts[s.id] = draft;
        sessions.push(s);
        seen.add(s.id);
      }
      if (sessions.length) projects.push({ ...p, sessions });
    }
    if (!projects.length) return empty;
    const active = projects.find(p => p.id === saved.activeProjectId) ?? projects[0];
    const session = active.sessions.find(s => s.id === saved.activeSessionId) ?? active.sessions[0];
    return { projects, activeProjectId: active.id, activeSessionId: session.id, blocksBySession, drafts };
  } catch {
    return empty;
  }
}
