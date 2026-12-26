import { Fragment, useEffect, useLayoutEffect, useRef, useState, type MouseEvent as ReactMouseEvent } from "react";
import { focusBack, useFocusBack } from "../ui/focusBack";
import { menuKeys } from "../ui/menuKeys";
import { MoreHorizontal, Archive, ArchiveRestore, ChevronRight, Clock, Pin, PinOff, Eraser, FolderOpen, MessageSquare, Palette, ListChecks, PencilLine, Plus, Search, Server, Settings as SettingsIcon, SquarePen, Trash2, X } from "lucide-react";
import type { ProjectIcon, ProjectItem } from "../../types";
import { ProjectIconMenu, ProjectTile } from "../ui/controls";
import { useLang } from "../../app/i18n";
import type { TeamRun } from "../../app/sessions";
import { JobIcon } from "../chat/RunCard";

interface SidebarProps {
  projects: ProjectItem[];
  activeSessionId: string;
  runs: TeamRun[];
  agentView?: { run: string; index: number };
  onOpenAgent: (project: ProjectItem, run: TeamRun, index: number) => void;
  onArchive: (projectId: string, sessionId: string, archived: boolean) => void;
  onAssignFolder?: (id: string) => void;
  onPin: (id: string) => void;
  onPickFolder?: () => void;
  onPickServer?: () => void;
  onCreateProject: (name: string) => void;
  onNewSession: () => void;
  onOpenSession: (project: ProjectItem, sessionId: string) => void;
  onOpenSettings: () => void;
  onOpenTasks: () => void;
  onProjectStyleChange: (projectId: string, icon: ProjectIcon, color: string) => void;
  onNewSessionInProject: (projectId: string) => void;
  onRemoveProject: (id: string) => void;
  onCheckProject?: (id: string) => void;
  onRenameProject: (projectId: string, name: string) => void;
  onRenameSession: (projectId: string, sessionId: string, title: string) => void;
  onClearSession: (sessionId: string) => void;
  onDeleteSession: (projectId: string, sessionId: string) => void;
  // Session ids running right now, so each chat shows whether it is working.
  working?: string[];
  // Messages waiting in the queue of each chat.
  waiting?: Record<string, number>;
  // Lowercased searchable text per chat, so search also matches message content.
  searchText?: Record<string, string>;
}

type CtxMenu =
  | { x: number; y: number; kind: "project"; pid: string }
  | { x: number; y: number; kind: "session"; pid: string; sid: string };

// The search field and the name of a chat give the focus to the button that takes their place.
const toPlace = focusBack();

export default function Sidebar({
  projects,
  activeSessionId,
  runs, agentView, onOpenAgent, onArchive,
  onPin, onAssignFolder, onPickFolder, onPickServer,
  onCreateProject,
  onNewSession,
  onOpenSession,
  onOpenSettings,
  onOpenTasks,
  onProjectStyleChange,
  onNewSessionInProject,
  onRemoveProject, onCheckProject,
  onRenameProject,
  onRenameSession,
  onClearSession,
  onDeleteSession,
  working, waiting,
  searchText,
}: SidebarProps) {
  const { t } = useLang();
  const [searchOpen, setSearchOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({});
  const [pickerFor, setPickerFor] = useState<string | null>(null);
  const [archiveOpen, setArchiveOpen] = useState<Record<string, boolean | undefined>>({});
  const [ctxMenu, setCtxMenu] = useState<CtxMenu | null>(null);
  const [confirmKind, setConfirmKind] = useState<"clear" | "delete" | null>(null);
  const [renamingProject, setRenamingProject] = useState<string | null>(null);
  const [renamingSession, setRenamingSession] = useState<{ pid: string; sid: string } | null>(null);
  const [renameDraft, setRenameDraft] = useState("");

  const menu = useRef<HTMLDivElement>(null);
  const opener = useRef<HTMLElement | null>(null);
  const closeCtx = () => {
    // Back to where the menu was opened from, before anything it starts takes the focus.
    if (menu.current?.contains(document.activeElement) && opener.current?.isConnected) opener.current.focus();
    setCtxMenu(null);
    setConfirmKind(null);
  };
  // Placed by its real size, then the first action (or Cancel) has the focus.
  useLayoutEffect(() => {
    const el = menu.current;
    if (!el || !ctxMenu) return;
    el.style.left = Math.max(8, Math.min(ctxMenu.x, window.innerWidth - el.offsetWidth - 8)) + "px";
    el.style.top = Math.max(8, Math.min(ctxMenu.y, window.innerHeight - el.offsetHeight - 8)) + "px";
    el.querySelector("button")?.focus();
  }, [ctxMenu, confirmKind]);

  useEffect(() => {
    if (!ctxMenu) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape" && !e.defaultPrevented) { e.preventDefault(); closeCtx(); } };
    window.addEventListener("keydown", onKey);
    window.addEventListener("resize", closeCtx);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("resize", closeCtx);
    };
  }, [ctxMenu]);

  const openCtx = (e: ReactMouseEvent, menu: CtxMenu) => {
    e.preventDefault();
    e.stopPropagation();
    setPickerFor(null);
    setConfirmKind(null);
    const row = e.currentTarget as HTMLElement;
    opener.current = row.matches("button") ? row : row.querySelector<HTMLElement>(".proj-more");
    // The menu key and Shift+F10 come without a place of the mouse.
    const box = row.getBoundingClientRect(), byKey = !menu.x && !menu.y;
    setCtxMenu(byKey ? { ...menu, x: box.left + 24, y: box.bottom } : menu);
  };

  const commitRenameSession = () => {
    if (!renamingSession) return;
    const value = renameDraft.trim();
    if (value) onRenameSession(renamingSession.pid, renamingSession.sid, value);
    setRenamingSession(null);
  };

  const [creating, setCreating] = useState(false);
  // On the desktop a project always starts from a folder. The browser preview has no picker.
  const startProject = () => onPickFolder ? onPickFolder() : setCreating(open => !open);
  useEffect(() => {
    const project = projects.find(p => p.sessions.some(s => s.id === activeSessionId));
    if (project) setCollapsed(c => c[project.id] ? { ...c, [project.id]: false } : c);
    setQuery("");
    setSearchOpen(false);
    setCreating(false);
  }, [activeSessionId]);

  // Opening a chat of the archive shows it there, even if the archive was folded before.
  const archivedIn = projects.find(p => p.sessions.some(s => s.id === activeSessionId && s.archived))?.id;
  useEffect(() => {
    if (archivedIn) setArchiveOpen(a => a[archivedIn] === false ? { ...a, [archivedIn]: undefined } : a);
  }, [activeSessionId, archivedIn]);

  const q = query.trim().toLowerCase();
  const visible = projects
    .map((p) => ({
      ...p,
      sessions: q
        ? p.sessions.filter(
            (s) => s.title.toLowerCase().includes(q) || p.name.toLowerCase().includes(q)
              || (searchText?.[s.id] ?? "").includes(q),
          )
        : p.sessions,
    }))
    .filter((p) => p.sessions.length > 0)
    .sort((a,b) => Number(!!b.pinned) - Number(!!a.pinned));
  const menuSession = ctxMenu?.kind === "session" ? projects.find(p => p.id === ctxMenu.pid)?.sessions.find(s => s.id === ctxMenu.sid) : undefined;
  const pinned = projects.find(p => p.id === ctxMenu?.pid)?.pinned;

  // Folded or unfolded by hand, otherwise unfolded while a chat from it is open.
  const archiveShown = (p: ProjectItem) => archiveOpen[p.id] ?? p.id === archivedIn;
  // Active chats first, then the archive. A search looks through both.
  const rows = (p: ProjectItem): (ProjectItem["sessions"][number] | "archive")[] => {
    const archived = p.sessions.filter(s => s.archived);
    if (q || !archived.length) return p.sessions;
    return [...p.sessions.filter(s => !s.archived), "archive", ...(archiveShown(p) ? archived : [])];
  };
  // Agents of the latest run sit under their chat while it is open or still working.
  const agentsOf = (sid: string) => {
    const mine = runs.filter(run => run.sid === sid);
    const run = mine.find(r => r.id === agentView?.run) ?? mine[0];
    if (!run || (sid !== activeSessionId && run.phase !== "exploring")) return [];
    return run.jobs.map((job, index) => ({ run, job, index }));
  };

  const closeSearch = () => {
    setSearchOpen(false);
    setQuery("");
  };

  return (
    <aside className="sidebar">
      <nav className="side-nav">
        <button type="button" onClick={onNewSession}>
          <SquarePen size={16} />
          {t("newSession")}
        </button>
        {onPickFolder && <button type="button" className="open-folder" onClick={onPickFolder}>
          <FolderOpen size={16} />{t("openFolder")}
        </button>}
        {onPickServer && <button type="button" onClick={onPickServer}>
          <Server size={16} />{t("openServer")}
        </button>}
        {searchOpen ? (
          <div className="side-search" ref={toPlace}>
            <Search size={16} />
            <input
              autoFocus
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder={t("searchSessions")}
              aria-label={t("searchSessions")}
              onKeyDown={(e) => {
                if (e.key === "Escape") closeSearch();
              }}
            />
            <button type="button" onClick={closeSearch} aria-label={t("closeSearch")}>
              <X size={14} />
            </button>
          </div>
        ) : (
          <button type="button" onClick={() => setSearchOpen(true)}>
            <Search size={16} />
            {t("searchSessions")}
          </button>
        )}
        <button type="button" onClick={onOpenTasks}>
          <Clock size={16} />
          {t("tasksNav")}
        </button>
        <button type="button" onClick={onOpenSettings}>
          <SettingsIcon size={16} />
          {t("settings")}
        </button>
      </nav>

      <div className="side-scroll">
        <div className="projects-label">
          {t("projectsPage")}
          <button className="tb-icon" aria-label={t("newProject")} title={t("newProject")}
            onClick={() => { closeSearch(); startProject(); }}><Plus size={16} /></button>
        </div>
        {creating && <ProjectForm onSave={onCreateProject} onCancel={() => setCreating(false)} />}
        {!projects.length && !creating && <button className="session-row create-project"
          onClick={startProject}>{t("newProject")}</button>}
        {q && !visible.length && <div className="palette-empty">{t("noMatches")}</div>}
        {visible.map((p) => (
          <div key={p.id}>
            <div className="proj-head"
              onContextMenu={(e) => openCtx(e, { x: e.clientX, y: e.clientY, kind: "project", pid: p.id })}>
              <span className="proj-tile-wrap">
                <button
                  type="button"
                  className="proj-tile-btn"
                  aria-label={`${t("changeProjectIcon")}: ${p.name}`}
                  aria-haspopup="dialog"
                  aria-expanded={pickerFor === p.id}
                  onClick={() => setPickerFor((cur) => (cur === p.id ? null : p.id))}
                >
                  <ProjectTile icon={p.icon} color={p.dot} size={24} />
                </button>
                {pickerFor === p.id && (
                  <ProjectIconMenu
                    icon={p.icon}
                    color={p.dot}
                    onPick={(icon, color) => onProjectStyleChange(p.id, icon, color)}
                    onClose={() => setPickerFor(null)}
                  />
                )}
              </span>
              <button
                type="button"
                className="proj-name-btn" title={p.root ?? p.name}
                aria-expanded={!!q || !collapsed[p.id]}
                onClick={() => setCollapsed((c) => ({ ...c, [p.id]: !c[p.id] }))}
              >
                {p.name}
              </button>
              {p.pinned && <Pin size={13} aria-hidden />}
              <button type="button" className="head-dots proj-more" aria-haspopup="menu" aria-expanded={ctxMenu?.kind === "project" && ctxMenu.pid === p.id}
                aria-label={t("more") + ": " + p.name} title={t("more")}
                onClick={e => openCtx(e, { x: 0, y: 0, kind: "project", pid: p.id })}><MoreHorizontal size={15} /></button>
            </div>
            {renamingProject === p.id && (
              <ProjectForm
                name={p.name}
                onSave={(name) => { onRenameProject(p.id, name); setRenamingProject(null); }}
                onCancel={() => setRenamingProject(null)}
              />
            )}
            {(q || !collapsed[p.id]) && (
              <div className="proj-sessions">
                {rows(p).map((s) => s === "archive" ? (
                  <button key="archive" type="button" className="session-row archive-row" aria-expanded={archiveShown(p)}
                    onClick={() => setArchiveOpen(a => ({ ...a, [p.id]: !archiveShown(p) }))}>
                    <ChevronRight size={12} /><span className="s-title">{t("archived", { count: p.sessions.filter(x => x.archived).length })}</span>
                  </button>
                ) : renamingSession?.sid === s.id ? (
                  <form
                    key={s.id} ref={toPlace}
                    className="session-row session-rename"
                    onSubmit={(e) => { e.preventDefault(); commitRenameSession(); }}
                    onBlur={(e) => {
                      if (!e.currentTarget.contains(e.relatedTarget as Node)) commitRenameSession();
                    }}
                  >
                    <span className="session-ico">
                      <MessageSquare size={12} />
                    </span>
                    <input
                      autoFocus
                      value={renameDraft}
                      onChange={(e) => setRenameDraft(e.target.value)}
                      onKeyDown={(e) => { if (e.key === "Escape") setRenamingSession(null); }}
                      aria-label={t("renameSession")}
                    />
                  </form>
                ) : (
                  <Fragment key={s.id}>
                  <button
                    type="button"
                    className={`session-row${s.id === activeSessionId && !agentView ? " active" : ""}${s.archived ? " is-archived" : ""}`}
                    title={s.title} aria-current={s.id === activeSessionId && !agentView ? "page" : undefined}
                    onClick={() => { closeSearch(); setCollapsed(c => ({ ...c, [p.id]: false })); onOpenSession(p, s.id); }}
                    onContextMenu={(e) => openCtx(e, { x: e.clientX, y: e.clientY, kind: "session", pid: p.id, sid: s.id })}
                  >
                    <span className="session-ico">
                      <MessageSquare size={12} />
                    </span>
                    <span className="s-title">{s.title}</span>
                    {!!waiting?.[s.id] && <span className="sess-waiting" title={t("queuedMessages", { count: waiting[s.id] })}>{waiting[s.id]}</span>}
                    {working?.includes(s.id) && <span className="sess-working" role="img" aria-label={t("runningNow")} title={t("runningNow")} />}
                  </button>
                  {agentsOf(s.id).map(({ run, job, index }) => (
                    <button key={run.id + index} type="button" title={job.title}
                      className={`session-row agent-row${agentView?.run === run.id && agentView.index === index ? " active" : ""}`}
                      aria-current={agentView?.run === run.id && agentView.index === index ? "page" : undefined}
                      onClick={() => onOpenAgent(p, run, index)}>
                      <JobIcon status={job.status} /><span className="s-title">{job.title}</span>
                    </button>
                  ))}
                  </Fragment>
                ))}
              </div>
            )}
          </div>
        ))}
      </div>

      {ctxMenu && (
        <>
          <div className="ctx-backdrop" onClick={closeCtx}
            onContextMenu={(e) => { e.preventDefault(); closeCtx(); }} />
          <div
            ref={menu}
            className="ctx-menu"
            role={confirmKind ? "alertdialog" : "menu"}
            onKeyDown={e => { if (e.key === "Tab" && !confirmKind) { e.preventDefault(); closeCtx(); } else menuKeys(e); }}
            onContextMenu={(e) => e.preventDefault()}
          >
            {ctxMenu.kind === "project" ? (
              <>
                <button type="button" role="menuitem" onClick={() => { onNewSessionInProject(ctxMenu.pid); closeCtx(); }}>
                  <SquarePen size={14} />
                  {t("newSession")}
                </button>
                <button type="button" role="menuitem" onClick={() => { onPin(ctxMenu.pid); closeCtx(); }}>
                  {pinned ? <PinOff size={15}/> : <Pin size={15}/>} {t(pinned ? "unpin" : "pin")}
                </button>
                {onAssignFolder && <button type="button" role="menuitem" onClick={() => { closeCtx(); onAssignFolder(ctxMenu.pid); }}>
                  <FolderOpen size={15} />
                  {t(projects.find(p => p.id === ctxMenu.pid)?.root ? "changeFolder" : "assignFolder")}
                </button>}
                {onCheckProject && projects.find(p => p.id === ctxMenu.pid)?.root && <button type="button" role="menuitem" onClick={() => { closeCtx(); onCheckProject(ctxMenu.pid); }}>
                  <ListChecks size={14} />
                  {t("checkTitle")}
                </button>}
                <button type="button" role="menuitem" onClick={() => { setRenamingProject(ctxMenu.pid); closeCtx(); }}>
                  <PencilLine size={14} />
                  {t("rename")}
                </button>
                <button type="button" role="menuitem" onClick={() => { setPickerFor(ctxMenu.pid); closeCtx(); }}>
                  <Palette size={14} />
                  {t("changeProjectIcon")}
                </button>
                <button type="button" role="menuitem" className="danger" onClick={() => { onRemoveProject(ctxMenu.pid); closeCtx(); }}>
                  <Trash2 size={14} />{t("removeProject")}
                </button>
              </>
            ) : confirmKind ? (
              <>
                <p role="alert">
                  {t(confirmKind === "clear" ? "confirmClearMessages" : "confirmDeleteSession")}
                </p>
                <div className="confirm-actions">
                  <button type="button" onClick={() => setConfirmKind(null)}>{t("cancel")}</button>
                  <button
                    type="button"
                    className="danger"
                    onClick={() => {
                      if (ctxMenu.kind !== "session") return;
                      if (confirmKind === "clear") onClearSession(ctxMenu.sid);
                      else onDeleteSession(ctxMenu.pid, ctxMenu.sid);
                      closeCtx();
                    }}
                  >
                    {t(confirmKind === "clear" ? "clearMessages" : "deleteSession")}
                  </button>
                </div>
              </>
            ) : (
              <>
                <button type="button" role="menuitem" onClick={() => {
                  const title = projects.find((p) => p.id === ctxMenu.pid)?.sessions.find((s) => s.id === ctxMenu.sid)?.title ?? "";
                  setRenameDraft(title);
                  setRenamingSession({ pid: ctxMenu.pid, sid: ctxMenu.sid });
                  closeCtx();
                }}>
                  <PencilLine size={14} />
                  {t("rename")}
                </button>
                <button type="button" role="menuitem" onClick={() => { onArchive(ctxMenu.pid, ctxMenu.sid, !menuSession?.archived); closeCtx(); }}>
                  {menuSession?.archived ? <ArchiveRestore size={14} /> : <Archive size={14} />}
                  {t(menuSession?.archived ? "unarchive" : "archive")}
                </button>
                <button type="button" role="menuitem" onClick={() => setConfirmKind("clear")}>
                  <Eraser size={14} />
                  {t("clearMessages")}
                </button>
                <button type="button" role="menuitem" className="danger" onClick={() => setConfirmKind("delete")}>
                  <Trash2 size={14} />
                  {t("deleteSession")}
                </button>
              </>
            )}
          </div>
        </>
      )}
    </aside>
  );
}

export function ProjectForm({ name = "", onSave, onCancel }: {
  name?: string;
  onSave: (name: string) => void;
  onCancel: () => void;
}) {
  const { t } = useLang();
  const back = useFocusBack();
  const [value, setValue] = useState(name);
  return <form ref={back} className="project-form" data-unsaved={value.trim() !== name || undefined} onSubmit={e => {
    e.preventDefault();
    if (value.trim()) onSave(value.trim());
  }} onKeyDown={e => {
    if (e.key === "Escape") { e.stopPropagation(); onCancel(); }
  }}>
    <input autoFocus maxLength={80} placeholder={t("projectName")} aria-label={t("projectName")}
      value={value} onChange={e => setValue(e.target.value)} />
    <button className="set-btn primary" disabled={!value.trim()}>{t(name ? "rename" : "add")}</button>
    <button type="button" className="tb-icon" onClick={onCancel} aria-label={t("cancel")}><X size={14}/></button>
  </form>;
}
