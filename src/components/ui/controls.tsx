import {
  BookOpen,
  Briefcase,
  Bug,
  Camera,
  ChartColumn,
  Check,
  ChevronDown, Shuffle,
  Cloud,
  Compass,
  Cpu,
  Database,
  FlaskConical,
  Folder,
  FolderCode,
  Gem,
  GitBranch,
  Globe,
  GraduationCap,
  Hammer,
  Heart,
  Layers,
  Leaf,
  Lightbulb,
  Music,
  Palette,
  Rocket,
  Server,
  SquareTerminal,
  Star,
  Target,
  Wrench,
  Zap,
  type LucideIcon,
} from "lucide-react";
import { useLayoutEffect, useRef, type ComponentProps } from "react";
import type { ProjectIcon } from "../../types";
import { useLang } from "../../app/i18n";
import { colorNames, iconNames } from "./iconNames";
import { gridKeys } from "./menuKeys";

const PROJECT_ICONS: Record<ProjectIcon, LucideIcon> = {
  code: FolderCode,
  globe: Globe,
  terminal: SquareTerminal,
  folder: Folder,
  book: BookOpen,
  chart: ChartColumn,
  rocket: Rocket,
  star: Star,
  zap: Zap,
  cpu: Cpu,
  database: Database,
  server: Server,
  cloud: Cloud,
  "git-branch": GitBranch,
  bug: Bug,
  wrench: Wrench,
  palette: Palette,
  camera: Camera,
  music: Music,
  briefcase: Briefcase,
  "graduation-cap": GraduationCap,
  lightbulb: Lightbulb,
  target: Target,
  gem: Gem,
  layers: Layers,
  compass: Compass,
  leaf: Leaf,
  hammer: Hammer,
  flask: FlaskConical,
  heart: Heart,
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

export const PROJECT_COLORS = [
  "#4f83cc",
  "#7fb069",
  "#e8a33d",
  "#d97757",
  "#9a6ee8",
  "#3fb6b2",
  "#e05c7a",
  "#8a8b7a",
  "#c9a227",
];

const PROJECT_ICON_OPTIONS = Object.entries(PROJECT_ICONS) as [ProjectIcon, LucideIcon][];

/** Popover under a project tile: pick an icon and a brand color (applies live). */
export function ProjectIconMenu({
  icon,
  color,
  onPick,
  onClose,
}: {
  icon: ProjectIcon;
  color: string;
  onPick: (icon: ProjectIcon, color: string) => void;
  onClose: () => void;
}) {
  const { t, lang } = useLang();
  const icons = iconNames(lang), colors = colorNames(lang);
  const menu = useRef<HTMLDivElement>(null);
  const close = () => {
    menu.current?.parentElement?.querySelector<HTMLElement>(".proj-tile-btn")?.focus();
    onClose();
  };
  // Fixed to the window: the scrolling sidebar would otherwise cut the menu off.
  useLayoutEffect(() => {
    const el = menu.current;
    const anchor = el?.parentElement?.getBoundingClientRect();
    if (!el || !anchor) return;
    el.style.left = Math.max(8, Math.min(anchor.left, window.innerWidth - el.offsetWidth - 8)) + "px";
    el.style.top = Math.max(8, Math.min(anchor.bottom + 8, window.innerHeight - el.offsetHeight - 8)) + "px";
    (el.querySelector<HTMLElement>("[aria-pressed=true]") ?? el.querySelector("button"))?.focus();
  }, []);
  return (
    <>
      <div ref={menu} className="proj-menu" role="dialog" aria-label={t("changeProjectIcon")}
        onKeyDown={e => { if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); close(); } else gridKeys(e); }}
        onBlur={e => { if (e.relatedTarget && !e.currentTarget.parentElement?.contains(e.relatedTarget)) onClose(); }}>
        <div className="proj-menu-label">{t("projectIcon")}</div>
        <div className="proj-menu-icons">
          {PROJECT_ICON_OPTIONS.map(([id], i) => (
            <button
              key={id}
              type="button"
              className={`proj-pick-icon${id === icon ? " active" : ""}`}
              aria-label={icons[i]} title={icons[i]}
              aria-pressed={id === icon}
              onClick={() => onPick(id, color)}
            >
              <ProjectTile icon={id} color={color} size={28} />
            </button>
          ))}
        </div>
        <div className="proj-menu-label">{t("projectColor")}</div>
        <div className="proj-menu-colors">
          {PROJECT_COLORS.map((c, i) => (
            <button
              key={c}
              type="button"
              className={`proj-pick-color${c === color ? " active" : ""}`}
              style={{ background: c }}
              aria-label={colors[i]} title={colors[i]}
              aria-pressed={c === color}
              onClick={() => onPick(icon, c)}
            >
              {c === color && <Check size={13} />}
            </button>
          ))}
        </div>
      </div>
      <div className="proj-menu-backdrop" onClick={close} />
    </>
  );
}

export function AvatarChip({ letter }: { letter: string }) {
  return <span className="avatar-chip">{letter}</span>;
}

export function TokenRing({ label, ratio }: { label: string; ratio: number }) {
  return (
    <span className="token-ring">
      <svg width="17" height="17" viewBox="0 0 20 20">
        <circle cx="10" cy="10" r="8" fill="none" stroke="var(--border2)" strokeWidth="1.6" />
        <circle
          cx="10"
          cy="10"
          r="8"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.6"
          strokeDasharray="50.3"
          strokeDashoffset={50.3 * (1 - Math.min(1, Math.max(0, ratio)))}
          transform="rotate(-90 10 10)"
        />
      </svg>
      {label}
    </span>
  );
}

export function PickButton({
  model,
  label,
  open,
  onClick,
  instead, note, title, popup = "menu",
}: {
  label: string;
  model?: boolean;
  // Another model answers right now, or the chosen one has to wait.
  instead?: boolean;
  note?: string;
  title?: string;
  // What opens under it: a plain menu, or a window with a field in it.
  popup?: "menu" | "dialog";
  open: boolean;
  onClick: () => void;
}) {
  return (
    <button type="button" title={title ?? label} className={(model ? "pick-btn model-pick" : "pick-btn") + (instead ? " instead" : "")} onClick={onClick} aria-haspopup={popup} aria-expanded={open}>
      {instead && <Shuffle size={14} />}
      <span>{label}</span>
      {note && <span className="pick-note">{note}</span>}
      <ChevronDown size={13} className="chev" />
    </button>
  );
}

export function DropMenu({
  items,
  onPick,
  ...rest
}: Omit<ComponentProps<"div">, "children" | "className" | "role"> & {
  items: { label: string; value?: string; active?: boolean }[];
  onPick: (value: string) => void;
}) {
  return (
    <div {...rest} className="drop-menu" role="menu">
      {items.map((it) => (
        <button key={it.label} type="button" role="menuitem" onClick={() => onPick(it.value ?? it.label)}>
          {it.label}
          {it.active && <Check size={14} className="check" />}
        </button>
      ))}
    </div>
  );
}
