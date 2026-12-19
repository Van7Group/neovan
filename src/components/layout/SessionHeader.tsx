import { useEffect, useRef, useState } from "react";
import { MoreHorizontal, PanelRight, PencilLine, Trash2, Eraser } from "lucide-react";
import type { ProjectIcon, ProjectItem } from "../../types";
import { ProjectIconMenu, ProjectTile, TokenRing } from "../ui/controls";
import { useLang } from "../../app/i18n";

export default function SessionHeader({
  project,
  title,
  contextLabel,
  panelOpen,
  onTogglePanel,
  onRenameSession,
  onClearSession,
  onDeleteSession,
  onProjectStyleChange,
}: {
  project: ProjectItem;
  title: string;
  contextLabel: string;
  panelOpen: boolean;
  onTogglePanel: () => void;
  onRenameSession: (title: string) => void;
  onClearSession: () => void;
  onDeleteSession: () => void;
  onProjectStyleChange: (icon: ProjectIcon, color: string) => void;
}) {
  const { t } = useLang();
  const [menuOpen, setMenuOpen] = useState(false);
  const [pickerOpen, setPickerOpen] = useState(false);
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
      <span className="proj-tile-wrap">
        <button
          type="button"
          className="proj-tile-btn"
          aria-label={`${t("changeProjectIcon")}: ${project.name}`}
          aria-expanded={pickerOpen}
          onClick={() => setPickerOpen((v) => !v)}
        >
          <ProjectTile icon={project.icon} color={project.dot} size={24} />
        </button>
        {pickerOpen && (
          <ProjectIconMenu
            icon={project.icon}
            color={project.dot}
            onPick={onProjectStyleChange}
            onClose={() => setPickerOpen(false)}
          />
        )}
      </span>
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
          aria-label={t("renameSession")}
        />
      ) : (
        <span className="crumb-title">{title}</span>
      )}
      {!editing && (
        <span className="head-menu-wrap">
          <button
            type="button"
            className="head-dots"
            aria-label={t("more")}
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
                  {t("rename")}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setMenuOpen(false);
                    onClearSession();
                  }}
                >
                  <Eraser size={14} />
                  {t("clearMessages")}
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
                  {t("deleteSession")}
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
          aria-label={t("panel")}
        >
          <PanelRight size={16} />
        </button>
      </div>
    </header>
  );
}
