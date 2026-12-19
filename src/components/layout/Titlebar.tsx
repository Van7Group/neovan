import { Menu, Minus, PanelLeft, Square, X } from "lucide-react";
import { isTauri } from "../../app/updates";

async function windowAction(action: "minimize" | "toggleMaximize" | "close") {
  try {
    const { getCurrentWindow } = await import("@tauri-apps/api/window");
    await getCurrentWindow()[action]();
  } catch {
    // browser/dev mode: the browser chrome owns the window
  }
}

export default function Titlebar({
  sideOpen,
  onToggleSide,
}: {
  sideOpen: boolean;
  onToggleSide: () => void;
}) {
  const desktop = isTauri();
  return (
    <div className="titlebar-strip">
      <button type="button" className="tb-icon" onClick={onToggleSide} aria-label="Меню">
        <Menu size={16} />
      </button>
      <button
        type="button"
        className={`tb-icon${sideOpen ? " active" : ""}`}
        onClick={onToggleSide}
        aria-label="Боковая панель"
      >
        <PanelLeft size={15} />
      </button>
      {desktop && (
        <div className="win-controls">
          <button type="button" aria-label="Свернуть" onClick={() => void windowAction("minimize")}>
            <Minus size={14} />
          </button>
          <button type="button" aria-label="Развернуть" onClick={() => void windowAction("toggleMaximize")}>
            <Square size={11} />
          </button>
          <button
            type="button"
            className="close"
            aria-label="Закрыть"
            onClick={() => void windowAction("close")}
          >
            <X size={15} />
          </button>
        </div>
      )}
    </div>
  );
}
