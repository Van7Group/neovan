import { useState } from "react";
import { useLang } from "../app/i18n";
import { useFocusBack } from "./ui/focusBack";
import { nextItem } from "./ui/menuKeys";

export interface PaletteCommand {
  label: string;
  hint?: string;
  // Chats, models and themes are many, so they show up only in a search.
  found?: boolean;
  run: () => void;
}

export function matching(commands: PaletteCommand[], query: string) {
  const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  return commands.filter(c => (words.length || !c.found) && words.every(w => (c.label + " " + (c.found ? c.hint ?? "" : "")).toLowerCase().includes(w))).slice(0, 60);
}

export function CommandPalette({ commands, onClose }: { commands: PaletteCommand[]; onClose: () => void }) {
  const { t } = useLang();
  const back = useFocusBack();
  const [query, setQuery] = useState("");
  const [selected, setSelected] = useState(0);
  const filtered = matching(commands, query);
  const runAt = (index: number) => {
    const cmd = filtered[index];
    if (!cmd) return;
    onClose();
    cmd.run();
  };
  return (
    <div className="palette-scrim" onClick={onClose}
      // A press on the backdrop would drop the focus before the palette can give it back.
      onMouseDown={e => { if (e.target === e.currentTarget) e.preventDefault(); }}>
      <div ref={back} className="palette" onClick={e => e.stopPropagation()} role="dialog" aria-modal="true" aria-label={t("palette")}
        onKeyDown={e => {
          if (e.nativeEvent.isComposing) return;
          if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); onClose(); return; }
          // The focus stays in the field, the list only shows what Enter will do.
          if (e.key === "Tab") { e.preventDefault(); return; }
          if (e.key === "Enter") { e.preventDefault(); runAt(selected); return; }
          const next = nextItem(e.key, selected, filtered.length, true);
          if (next !== undefined) { e.preventDefault(); setSelected(next); }
        }}>
        <input autoFocus role="combobox" aria-label={t("palette")} aria-expanded aria-controls="palette-list" aria-activedescendant={filtered[selected] ? "palette-" + selected : undefined}
          value={query} onChange={e => { setQuery(e.target.value); setSelected(0); }} placeholder={t("palettePlaceholder")} />
        <div className="palette-list" id="palette-list" role="listbox">
          {filtered.map((c, i) => (
            <button key={i} id={"palette-" + i} type="button" role="option" aria-selected={i === selected} tabIndex={-1}
              ref={i === selected ? el => el?.scrollIntoView({ block: "nearest" }) : undefined}
              className={`palette-item${i === selected ? " active" : ""}`}
              onMouseMove={() => { if (i !== selected) setSelected(i); }} onMouseDown={e => e.preventDefault()} onClick={() => runAt(i)}>
              <span>{c.label}</span>
              {c.hint && <span className="kbd">{c.hint}</span>}
            </button>
          ))}
          {filtered.length === 0 && <div className="palette-empty">{t("paletteEmpty")}</div>}
        </div>
      </div>
    </div>
  );
}
