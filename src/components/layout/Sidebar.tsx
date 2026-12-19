import { useState } from "react";
import { History, MessageSquare, Search, Settings as SettingsIcon, SquarePen, X } from "lucide-react";
import type { ProjectItem } from "../../types";
import { ProjectTile } from "../ui/controls";

interface SidebarProps {
  projects: ProjectItem[];
  activeSessionId: string;
  automationsOpen: boolean;
  onNewSession: () => void;
  onOpenSession: (project: ProjectItem, sessionId: string) => void;
  onOpenAutomations: () => void;
  onOpenSettings: () => void;
}

export default function Sidebar({
  projects,
  activeSessionId,
  automationsOpen,
  onNewSession,
  onOpenSession,
  onOpenAutomations,
  onOpenSettings,
}: SidebarProps) {
  const [searchOpen, setSearchOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({});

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
          Новая сессия
        </button>
        {searchOpen ? (
          <div className="side-search">
            <Search size={16} />
            <input
              autoFocus
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Поиск сессий"
              onKeyDown={(e) => {
                if (e.key === "Escape") closeSearch();
              }}
            />
            <button type="button" onClick={closeSearch} aria-label="Закрыть поиск">
              <X size={14} />
            </button>
          </div>
        ) : (
          <button type="button" onClick={() => setSearchOpen(true)}>
            <Search size={16} />
            Поиск сессий
          </button>
        )}
        <button
          type="button"
          className={automationsOpen ? "active" : ""}
          onClick={onOpenAutomations}
        >
          <History size={16} />
          Автоматизации
        </button>
        <button type="button" onClick={onOpenSettings}>
          <SettingsIcon size={16} />
          Настройки
        </button>
      </nav>

      <div className="side-scroll">
        <div className="recent-label">Недавние</div>
        {visible.map((p) => (
          <div key={p.id}>
            <button
              type="button"
              className="proj-head"
              onClick={() => setCollapsed((c) => ({ ...c, [p.id]: !c[p.id] }))}
            >
              <ProjectTile icon={p.icon} color={p.dot} size={24} />
              {p.name}
            </button>
            {!collapsed[p.id] && (
              <div className="proj-sessions">
                {p.sessions.map((s) => (
                  <button
                    key={s.id}
                    type="button"
                    className={`session-row${s.id === activeSessionId && !automationsOpen ? " active" : ""}`}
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
