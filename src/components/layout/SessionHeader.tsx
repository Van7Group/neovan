import { useLayoutEffect, useRef, useState } from "react";
import { menuKeys } from "../ui/menuKeys";
import { ChevronRight, Download, MoreHorizontal, PanelRight, PencilLine, Trash2, Eraser } from "lucide-react";
import type { ProjectIcon, ProjectItem } from "../../types";
import { ProjectIconMenu, ProjectTile } from "../ui/controls";
import { SessionMeters, type MeterProps } from "./SessionMeters";
import { useLang } from "../../app/i18n";

const SETTLE = 400;
type MenuView = "actions" | "clear" | "delete";

export default function SessionHeader({
  project,
  title,
  working,
  meters,
  panelOpen,
  onTogglePanel,
  onRenameSession,
  onClearSession,
  onDeleteSession,
  onProjectStyleChange, onExport,
}: {
  project: ProjectItem;
  title: string;
  working: boolean;
  meters: MeterProps;
  panelOpen: boolean;
  onTogglePanel: () => void;
  onRenameSession: (title: string) => void;
  onClearSession: () => void;
  onDeleteSession: () => void;
  onExport?: () => void;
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

  const asked = useRef(0);
  const ask = (view: MenuView) => { asked.current = Date.now(); setMenu(now => now && { ...now, view }); };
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
          aria-haspopup="dialog"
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
      <ChevronRight size={13} className="crumb-sep" />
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
        <span className="crumb-title" title={title}>{title}</span>
      )}
      {!editing && (
        <div className="head-menu-wrap" onBlur={event => {
          if (event.relatedTarget && !event.currentTarget.contains(event.relatedTarget)) setMenu(null);
        }}>
          <button
            ref={trigger}
            type="button"
            className="head-dots"
            aria-label={t("more")}
            aria-haspopup="menu"
            aria-expanded={!!menu}
            onClick={e => setMenu(menu ? null : { view: "actions", left: e.currentTarget.offsetLeft })}
          >
            <MoreHorizontal size={15} />
          </button>
          {menu && (
            <>
              <div className="drop-menu down head-menu" onKeyDown={menuKeys}
                role={menu.view === "actions" ? "menu" : "alertdialog"}
                aria-label={t(menu.view === "actions" ? "more" : menu.view === "clear" ? "clearMessages" : "deleteSession")} style={{
                left: `clamp(8px, ${menu.left}px, 100% - var(--menu-width) - 8px)`,
              }}>
                {menu.view === "actions" ? (
                  <>
                    <button type="button" role="menuitem" autoFocus onClick={() => {
                      setMenu(null);
                      setEditing(true);
                    }}>
                      <PencilLine size={14} />
                      {t("rename")}
                    </button>
                    {onExport && <button type="button" role="menuitem" onClick={() => { closeMenu(); onExport(); }}>
                      <Download size={14} />
                      {t("exportChat")}
                    </button>}
                    <button type="button" role="menuitem" disabled={working} onClick={() => ask("clear")}>
                      <Eraser size={14} />
                      {t("clearMessages")}
                    </button>
                    <button type="button" role="menuitem" disabled={working} className="danger"
                      onClick={() => ask("delete")}>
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
                        // The second half of a double click on the menu item is not an answer.
                        if (Date.now() - asked.current < SETTLE) return;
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
          aria-pressed={panelOpen}
          aria-label={t("panel")}
        >
          <PanelRight size={16} />
        </button>
      </div>
    </header>
  );
}
