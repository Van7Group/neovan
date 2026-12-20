import { useEffect, useState } from "react";
import { FolderOpen, MessageSquare, Plus, Search, Settings as SettingsIcon, SquarePen, X } from "lucide-react";
import type { ProjectIcon, ProjectItem } from "../../types";
import { ProjectIconMenu, ProjectTile } from "../ui/controls";
import { useLang } from "../../app/i18n";

interface SidebarProps {
  projects: ProjectItem[];
  activeSessionId: string;
  onPickFolder?: () => void;
  onCreateProject: (name: string) => void;
  onNewSession: () => void;
  onOpenSession: (project: ProjectItem, sessionId: string) => void;
  onOpenSettings: () => void;
  onProjectStyleChange: (projectId: string, icon: ProjectIcon, color: string) => void;
}

export default function Sidebar({
  projects,
  activeSessionId,
  onPickFolder,
  onCreateProject,
  onNewSession,
  onOpenSession,
  onOpenSettings,
  onProjectStyleChange,
}: SidebarProps) {
  const { t, lang } = useLang();
  const [searchOpen, setSearchOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({});
  const [pickerFor, setPickerFor] = useState<string | null>(null);

  const [creating, setCreating] = useState(false);
  useEffect(() => {
    const project = projects.find(p => p.sessions.some(s => s.id === activeSessionId));
    if (project) setCollapsed(c => c[project.id] ? { ...c, [project.id]: false } : c);
    setQuery("");
    setSearchOpen(false);
    setCreating(false);
  }, [activeSessionId]);

  const q = query.trim().toLowerCase();
  const visible = projects
    .map((p) => ({
      ...p,
      sessions: q
        ? p.sessions.filter(
            (s) => s.title.toLowerCase().includes(q) || p.name.toLowerCase().includes(q),
          )
        : p.sessions,
    }))
    .filter((p) => p.sessions.length > 0);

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
          <FolderOpen size={16} />{lang === "ru" ? "Открыть папку" : "Open folder"}
        </button>}
        {searchOpen ? (
          <div className="side-search">
            <Search size={16} />
            <input
              autoFocus
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder={t("searchSessions")}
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
        <button type="button" onClick={onOpenSettings}>
          <SettingsIcon size={16} />
          {t("settings")}
        </button>
      </nav>

      <div className="side-scroll">
        <div className="projects-label">
          {t("projectsPage")}
          <button className="tb-icon" aria-label={t("newProject")} title={t("newProject")}
            onClick={() => { closeSearch(); setCreating(!creating); }}><Plus size={16} /></button>
        </div>
        {creating && <ProjectForm onSave={onCreateProject} onCancel={() => setCreating(false)} />}
        {!projects.length && !creating && <button className="session-row create-project"
          onClick={() => setCreating(true)}>{t("newProject")}</button>}
        {q && !visible.length && <div className="palette-empty">{t("noMatches")}</div>}
        {visible.map((p) => (
          <div key={p.id}>
            <div className="proj-head">
              <span className="proj-tile-wrap">
                <button
                  type="button"
                  className="proj-tile-btn"
                  aria-label={`${t("changeProjectIcon")}: ${p.name}`}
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
                onClick={() => setCollapsed((c) => ({ ...c, [p.id]: !c[p.id] }))}
              >
                {p.name}
              </button>
            </div>
            {!collapsed[p.id] && (
              <div className="proj-sessions">
                {p.sessions.map((s) => (
                  <button
                    key={s.id}
                    type="button"
                    className={`session-row${s.id === activeSessionId ? " active" : ""}`}
                    onClick={() => onOpenSession(p, s.id)}
                  >
                    <span className="session-ico">
                      <MessageSquare size={12} />
                    </span>
                    <span className="s-title">{s.title}</span>
                  </button>
                ))}
              </div>
            )}
          </div>
        ))}
      </div>
    </aside>
  );
}

export function ProjectForm({ name = "", onSave, onCancel }: {
  name?: string;
  onSave: (name: string) => void;
  onCancel: () => void;
}) {
  const { t } = useLang();
  const [value, setValue] = useState(name);
  return <form className="project-form" onSubmit={e => {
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
