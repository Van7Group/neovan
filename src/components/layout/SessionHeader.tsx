import { MoreHorizontal, PanelRight, SquareTerminal } from "lucide-react";
import type { ProjectItem } from "../../types";
import { ProjectTile, TokenRing } from "../ui/controls";

export default function SessionHeader({
  project,
  title,
  panelOpen,
  onTogglePanel,
}: {
  project: ProjectItem;
  title: string;
  panelOpen: boolean;
  onTogglePanel: () => void;
}) {
  return (
    <header className="session-head">
      <ProjectTile icon={project.icon} color={project.dot} size={24} />
      <span className="crumb-proj">{project.name}</span>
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
