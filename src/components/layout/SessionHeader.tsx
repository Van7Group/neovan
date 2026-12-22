import { useLayoutEffect, useRef, useState } from "react";
import { MoreHorizontal, PanelRight, PencilLine, Trash2, Eraser } from "lucide-react";
import type { ProjectIcon, ProjectItem } from "../../types";
import { ProjectIconMenu, ProjectTile } from "../ui/controls";
import { SessionMeters, type MeterProps } from "./SessionMeters";
import { useLang } from "../../app/i18n";

type MenuView = "actions" | "clear" | "delete";

export default function SessionHeader({
  project,
  title,
  onReturn,
  working,
  meters,
  panelOpen,
  onTogglePanel,
  onRenameSession,
  onClearSession,
  onDeleteSession,
  onProjectStyleChange,
}: {
  project: ProjectItem;
  title: string;
  onReturn?: () => void;
  working: boolean;
  meters: MeterProps;
  panelOpen: boolean;
  onTogglePanel: () => void;
  onRenameSession: (title: string) => void;
  onClearSession: () => void;
  onDeleteSession: () => void;
  onProjectStyleChange: (icon: ProjectIcon, color: string) => void;
}) {
  const { t } = useLang();
  const [menu, setMenu] = useState<{ view: MenuView; left: number } | null>(null);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [editing, setEditing] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const restoreFocus = useRef(false);

  useLayoutEffect(() => {
    if (!editing && restoreFocus.current) {
      restoreFocus.current = false;
      trigger.current?.focus();
    }
  }, [editing]);

  const closeMenu = () => {
    setMenu(null);
    trigger.current?.focus();
  };

  return (
    <header className="session-head" onKeyDown={event => {
      if (event.key !== "Escape" || event.nativeEvent.isComposing) return;
      if (menu || pickerOpen) event.stopPropagation();
      if (menu) closeMenu();
      if (pickerOpen) setPickerOpen(false);
    }}>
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
      <span className="crumb-proj" title={project.name}>{project.name}</span>
      <span className="crumb-sep">/</span>
      {editing ? (
        <input
          autoFocus
          className="rename-input"
          defaultValue={title}
          onFocus={event => event.currentTarget.select()}
          onBlur={event => {
            const next = event.currentTarget.value.trim();
            setEditing(false);
            if (next && next !== title) onRenameSession(next);
          }}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing || (e.key !== "Escape" && e.key !== "Enter")) return;
            e.preventDefault();
            if (e.key === "Escape") e.currentTarget.value = title;
            restoreFocus.current = true;
            e.currentTarget.blur();
          }}
          aria-label={t("renameSession")}
        />
      ) : (
        onReturn ? <button type="button" className="crumb-title" title={t("backToChat")}
          aria-label={t("backToChat") + " " + title} onClick={onReturn}>{title}</button>
          : <span className="crumb-title" title={title}>{title}</span>
      )}
      {!editing && !onReturn && (
        <div className="head-menu-wrap" onBlur={event => {
          if (event.relatedTarget && !event.currentTarget.contains(event.relatedTarget)) setMenu(null);
        }}>
          <button
            ref={trigger}
            type="button"
            className="head-dots"
            aria-label={t("more")}
            aria-expanded={!!menu}
            onClick={e => setMenu(menu ? null : { view: "actions", left: e.currentTarget.offsetLeft })}
          >
            <MoreHorizontal size={15} />
          </button>
          {menu && (
            <>
              <div className="drop-menu down head-menu" style={{
                left: `clamp(8px, ${menu.left}px, 100% - var(--menu-width) - 8px)`,
              }}>
                {menu.view === "actions" ? (
                  <>
                    <button type="button" autoFocus onClick={() => {
                      setMenu(null);
                      setEditing(true);
                    }}>
                      <PencilLine size={14} />
                      {t("rename")}
                    </button>
                    <button type="button" disabled={working} onClick={() => setMenu({ ...menu, view: "clear" })}>
                      <Eraser size={14} />
                      {t("clearMessages")}
                    </button>
                    <button type="button" disabled={working} className="danger"
                      onClick={() => setMenu({ ...menu, view: "delete" })}>
                      <Trash2 size={14} />
                      {t("deleteSession")}
                    </button>
                  </>
                ) : (
                  <>
                    <p role="alert">{t(menu.view === "clear" ? "confirmClearMessages" : "confirmDeleteSession")}</p>
                    <div className="confirm-actions">
                      <button type="button" autoFocus onClick={closeMenu}>{t("cancel")}</button>
                      <button type="button" disabled={working} className="danger" onClick={() => {
                        closeMenu();
                        if (menu.view === "clear") onClearSession();
                        else onDeleteSession();
                      }}>
                        {t(menu.view === "clear" ? "clearMessages" : "deleteSession")}
                      </button>
                    </div>
                  </>
                )}
              </div>
              <div className="drop-backdrop" onClick={closeMenu} />
            </>
          )}
        </div>
      )}
      <div className="head-right">
        <SessionMeters {...meters} />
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
