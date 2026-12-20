import type { Block, ProjectItem } from "../types";

export const SESSION_KEY = "neovan-sessions-v1";

export interface Workspace {
  projects: ProjectItem[];
  activeProjectId: string;
  activeSessionId: string;
  blocksBySession: Record<string, Block[]>;
  drafts: Record<string, string>;
}

export function restoreWorkspace(raw: string | null, defaults: ProjectItem[]): Workspace {
  const fallback: Workspace = {
    projects: defaults,
    activeProjectId: defaults[0].id,
    activeSessionId: defaults[0].sessions[0].id,
    blocksBySession: {},
    drafts: {},
  };
  if (!raw) return fallback;
  try {
    const saved = JSON.parse(raw) as Workspace;
    const ids = new Set<string>();
    const projects = defaults.map(project => {
      const sessions = saved.projects.find(p => p.id === project.id)?.sessions;
      if (!Array.isArray(sessions) || !sessions.length) return project;
      for (const s of sessions) {
        if (typeof s.id !== "string" || !s.id || s.id in Object.prototype || ids.has(s.id)
          || typeof s.title !== "string" || typeof s.letter !== "string") throw Error("Invalid session");
        ids.add(s.id);
      }
      return { ...project, sessions };
    });
    const active = projects.find(p => p.id === saved.activeProjectId) ?? projects[0];
    const session = active.sessions.find(s => s.id === saved.activeSessionId) ?? active.sessions[0];
    const blocksBySession: Workspace["blocksBySession"] = {};
    const drafts: Workspace["drafts"] = {};
    for (const id of ids) {
      const messages = saved.blocksBySession?.[id];
      if (Array.isArray(messages)) {
        blocksBySession[id] = messages.filter(m =>
          (m?.type === "user" || m?.type === "assistant") && typeof m.text === "string" && m.text);
      }
      if (typeof saved.drafts?.[id] === "string") drafts[id] = saved.drafts[id];
    }
    return { projects, activeProjectId: active.id, activeSessionId: session.id, blocksBySession, drafts };
  } catch {
    return fallback;
  }
}
