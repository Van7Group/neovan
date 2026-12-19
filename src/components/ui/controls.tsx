import { Check, ChevronDown } from "lucide-react";

export function AvatarChip({ letter }: { letter: string }) {
  return <span className="avatar-chip">{letter}</span>;
}

export function TokenRing({ label = "32k" }: { label?: string }) {
  return (
    <span className="token-ring" title="Размер контекста">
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
