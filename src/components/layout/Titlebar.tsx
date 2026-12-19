import { Menu, Minus, PanelLeft, Square, X } from "lucide-react";

export default function Titlebar({
  sideOpen,
  onToggleSide,
}: {
  sideOpen: boolean;
  onToggleSide: () => void;
}) {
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
      <div className="win-controls">
        <button type="button" aria-label="Свернуть"><Minus size={14} /></button>
        <button type="button" aria-label="Развернуть"><Square size={11} /></button>
        <button type="button" className="close" aria-label="Закрыть"><X size={15} /></button>
      </div>
    </div>
  );
}
