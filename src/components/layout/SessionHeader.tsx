import { useEffect, useRef, useState } from "react";
import { MoreHorizontal, PanelRight, PencilLine, Trash2, Eraser } from "lucide-react";
import type { ProjectItem } from "../../types";
import { ProjectTile, TokenRing } from "../ui/controls";

export default function SessionHeader({
  project,
  title,
  contextLabel,
  panelOpen,
  onTogglePanel,
  onRenameSession,
  onClearSession,
  onDeleteSession,
}: {
  project: ProjectItem;
  title: string;
  contextLabel: string;
  panelOpen: boolean;
  onTogglePanel: () => void;
  onRenameSession: (title: string) => void;
  onClearSession: () => void;
  onDeleteSession: () => void;
}) {
  const [menuOpen, setMenuOpen] = useState(false);
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(title);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (editing) {
      setDraft(title);
      inputRef.current?.focus();
      inputRef.current?.select();
    }
  }, [editing, title]);

  const commitRename = () => {
    const next = draft.trim();
    setEditing(false);
    if (next && next !== title) onRenameSession(next);
  };

  return (
    <header className="session-head">
      <ProjectTile icon={project.icon} color={project.dot} size={24} />
      <span className="crumb-proj">{project.name}</span>
      <span className="crumb-sep">/</span>
      {editing ? (
        <input
          ref={inputRef}
          className="rename-input"
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onBlur={commitRename}
          onKeyDown={(e) => {
            if (e.key === "Enter") commitRename();
            if (e.key === "Escape") setEditing(false);
          }}
          aria-label="Название сессии"
        />
      ) : (
        <span className="crumb-title">{title}</span>
      )}
      {!editing && (
        <span className="head-menu-wrap">
          <button
            type="button"
            className="head-dots"
            aria-label="Ещё"
            aria-expanded={menuOpen}
            onClick={() => setMenuOpen((v) => !v)}
          >
            <MoreHorizontal size={15} />
          </button>
          {menuOpen && (
            <>
              <div className="drop-menu down head-menu">
                <button
                  type="button"
                  onClick={() => {
                    setMenuOpen(false);
                    setEditing(true);
                  }}
                >
                  <PencilLine size={14} />
                  Переименовать
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setMenuOpen(false);
                    onClearSession();
                  }}
                >
                  <Eraser size={14} />
                  Очистить сообщения
                </button>
                <button
                  type="button"
                  className="danger"
                  onClick={() => {
                    setMenuOpen(false);
                    onDeleteSession();
                  }}
                >
                  <Trash2 size={14} />
                  Удалить сессию
                </button>
              </div>
              <div className="drop-backdrop" onClick={() => setMenuOpen(false)} />
            </>
          )}
        </span>
      )}
      <div className="head-right">
        <TokenRing label={contextLabel} />
        <button
          type="button"
          className={`head-icon${panelOpen ? " active" : ""}`}
          onClick={onTogglePanel}
          aria-label="Панель"
        >
          <PanelRight size={16} />
        </button>
      </div>
    </header>
  );
}
