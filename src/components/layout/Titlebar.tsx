import { useEffect, useState } from "react";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { isTauri } from "../../app/updates";
import { describe, record } from "../../app/diagnostics";
import { Menu, PanelLeft, Minus, Square, Copy, X } from "lucide-react";
import { useLang } from "../../app/i18n";

const act = (done: Promise<void>) => { void done.catch(error => record("window", describe(error))); };

function WindowControls() {
  const { t } = useLang();
  const [maximized, setMaximized] = useState(false);
  useEffect(() => {
    const win = getCurrentWindow();
    let active = true;
    const sync = () => {
      void win.isMaximized().then(value => { if (active) setMaximized(value); }).catch(() => {});
    };
    sync();
    window.addEventListener("resize", sync);
    return () => { active = false; window.removeEventListener("resize", sync); };
  }, []);
  return (
    <div className="window-controls">
      <button type="button" aria-label={t("minimize")} onClick={() => act(getCurrentWindow().minimize())}>
        <Minus size={14} />
      </button>
      <button type="button" aria-label={t(maximized ? "restoreWindow" : "maximize")} onClick={() => act(getCurrentWindow().toggleMaximize())}>
        {maximized ? <Copy size={13} /> : <Square size={12} />}
      </button>
      <button type="button" aria-label={t("close")} onClick={() => act(getCurrentWindow().close())}>
        <X size={16} />
      </button>
    </div>
  );
}

export default function Titlebar({
  onMenu,
  sideOpen,
  onToggleSide,
}: {
  onMenu: () => void;
  sideOpen: boolean;
  onToggleSide: () => void;
}) {
  const { t } = useLang();
  return (
    <div className="titlebar-strip" data-tauri-drag-region="">
      <button type="button" className="tb-icon" onClick={onMenu} aria-label={t("palette")}>
        <Menu size={16} />
      </button>
      <button
        type="button"
        className={`tb-icon${sideOpen ? " active" : ""}`}
        onClick={onToggleSide}
        aria-pressed={sideOpen}
        aria-label={t("sidebar")}
      >
        <PanelLeft size={15} />
      </button>
      {isTauri() && <>
        <span className="window-title" data-tauri-drag-region="">NeoVan</span>
        <WindowControls />
      </>}
    </div>
  );
}
