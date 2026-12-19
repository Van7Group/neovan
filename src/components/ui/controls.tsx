import {
  BookOpen,
  ChartColumn,
  Check,
  ChevronDown,
  Folder,
  FolderCode,
  Globe,
  SquareTerminal,
  type LucideIcon,
} from "lucide-react";
import type { ProjectIcon } from "../../types";
import { useLang } from "../../app/i18n";

const PROJECT_ICONS: Record<ProjectIcon, LucideIcon> = {
  code: FolderCode,
  globe: Globe,
  terminal: SquareTerminal,
  folder: Folder,
  book: BookOpen,
  chart: ChartColumn,
};

/** Big friendly project tile: solid brand color with a white icon. */
export function ProjectTile({ icon, color, size = 26 }: { icon: ProjectIcon; color: string; size?: number }) {
  const Icon = PROJECT_ICONS[icon] ?? Folder;
  return (
    <span
      className="proj-tile"
      style={{
        width: size,
        height: size,
        background: `linear-gradient(145deg, ${color}, ${color}b3)`,
      }}
      aria-hidden
    >
      <Icon size={Math.round(size * 0.58)} strokeWidth={2} />
    </span>
  );
}

export function AvatarChip({ letter }: { letter: string }) {
  return <span className="avatar-chip">{letter}</span>;
}

export function TokenRing({ label = "0" }: { label?: string }) {
  const { t } = useLang();
  return (
    <span className="token-ring" title={t("contextTitle")}>
      <svg width="17" height="17" viewBox="0 0 20 20">
        <circle cx="10" cy="10" r="8" fill="none" stroke="#45463c" strokeWidth="1.6" />
        <circle
          cx="10"
          cy="10"
          r="8"
          fill="none"
          stroke="var(--primary)"
          strokeWidth="1.6"
          strokeDasharray="50.3"
          strokeDashoffset="26"
          transform="rotate(-90 10 10)"
        />
      </svg>
      {label}
    </span>
  );
}

export function PickButton({
  label,
  open,
  onClick,
}: {
  label: string;
  open: boolean;
  onClick: () => void;
}) {
  return (
    <button type="button" className="pick-btn" onClick={onClick} aria-expanded={open}>
      {label}
      <ChevronDown size={13} className="chev" />
    </button>
  );
}

export function DropMenu({
  items,
  onPick,
}: {
  items: { label: string; value?: string; active?: boolean }[];
  onPick: (value: string) => void;
}) {
  return (
    <div className="drop-menu">
      {items.map((it) => (
        <button key={it.label} type="button" onClick={() => onPick(it.value ?? it.label)}>
          {it.label}
          {it.active && <Check size={14} className="check" />}
        </button>
      ))}
    </div>
  );
}
