import { useState } from "react";
import { MessageSquare, Search, Settings as SettingsIcon, SquarePen, X } from "lucide-react";
import type { ProjectIcon, ProjectItem } from "../../types";
import { ProjectIconMenu, ProjectTile } from "../ui/controls";
import { useLang } from "../../app/i18n";

interface SidebarProps {
  projects: ProjectItem[];
  activeSessionId: string;
  onNewSession: () => void;
  onOpenSession: (project: ProjectItem, sessionId: string) => void;
  onOpenSettings: () => void;
  onProjectStyleChange: (projectId: string, icon: ProjectIcon, color: string) => void;
}

export default function Sidebar({
  projects,
  activeSessionId,
  onNewSession,
  onOpenSession,
  onOpenSettings,
  onProjectStyleChange,
}: SidebarProps) {
  const { t } = useLang();
  const [searchOpen, setSearchOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({});
  const [pickerFor, setPickerFor] = useState<string | null>(null);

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
        <div className="recent-label">{t("recent")}</div>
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
                className="proj-name-btn"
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
