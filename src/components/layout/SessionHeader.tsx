import { MoreHorizontal, PanelRight, SquareTerminal } from "lucide-react";
import { AvatarChip, TokenRing } from "../ui/controls";

export default function SessionHeader({
  projectName,
  title,
  panelOpen,
  onTogglePanel,
}: {
  projectName: string;
  title: string;
  panelOpen: boolean;
  onTogglePanel: () => void;
}) {
  return (
    <header className="session-head">
      <AvatarChip letter={projectName.charAt(0).toUpperCase()} />
      <span className="crumb-proj">{projectName}</span>
      <span className="crumb-sep">/</span>
      <span className="crumb-title">{title}</span>
      <button type="button" className="head-dots" aria-label="Ещё">
        <MoreHorizontal size={15} />
      </button>
      <div className="head-right">
        <TokenRing />
        <button
          type="button"
          className={`head-icon${panelOpen ? " active" : ""}`}
          onClick={onTogglePanel}
          aria-label="Панель"
        >
          <PanelRight size={16} />
        </button>
        <button type="button" className="head-icon" aria-label="Терминал">
          <SquareTerminal size={16} />
        </button>
      </div>
    </header>
  );
}
