import { useState } from "react";
import { ChevronRight, FilePen, Redo2, Undo2 } from "lucide-react";
import type { FileChange } from "../../app/diff";
import { useLang } from "../../app/i18n";

export function Counts({ changes }: { changes: FileChange[] }) {
  const sum = (key: "added" | "removed") => changes.reduce((n, c) => n + c[key], 0);
  return <span className="diff-counts"><b>+{sum("added")}</b><i>-{sum("removed")}</i></span>;
}

// With "at" and "onLine" the line numbers are buttons for a comment.
export function DiffView({ change, at, onLine }: { change: FileChange; at?: number[]; onLine?: (index: number) => void }) {
  const { t } = useLang();
  return <div className="diff" role="figure" aria-label={change.path}>
    {change.lines.map((line, i) => line === "@" ? <div key={i} className="diff-gap" />
      : <div key={i} className={line[0] === "+" ? "add" : line[0] === "-" ? "del" : ""}>{at && onLine && (line.trim() ? <button type="button" title={t("gitNote")} aria-label={t("gitNoteLine", { line: at[i] })} onClick={() => onLine(i)}>{at[i]}</button> : <i>{at[i]}</i>)}<span>{line[0]}</span>{line.slice(1) || " "}</div>)}
    {change.cut && <small>{t("diffCut")}</small>}
  </div>;
}

export interface UndoControl { undone: boolean; disabled: boolean; run: () => Promise<string | undefined> }

export function ChangeList({ changes, title = true, live = false, undo }: { changes: FileChange[]; title?: boolean; live?: boolean; undo?: UndoControl }) {
  const { t } = useLang();
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string>();
  const act = async () => {
    if (!undo || busy) return;
    setBusy(true);
    setNote(undefined);
    try { setNote(await undo.run()); } catch (error) { setNote(t("undoFailed", { error: String(error) })); }
    finally { setBusy(false); }
  };
  return <section className={undo?.undone ? "changes undone" : "changes"}>
    {title && <header><FilePen size={14} /><strong>{t(undo?.undone ? "editsUndone" : "changedFiles")}</strong><Counts changes={changes} />
      {undo && <button type="button" title={t("undoHint")} disabled={busy || undo.disabled} onClick={() => void act()}>
        {undo.undone ? <Redo2 size={13} /> : <Undo2 size={13} />}{t(undo.undone ? "redoEdits" : "undoEdits")}
      </button>}</header>}
    {note && <p role="status">{note}</p>}
    {changes.map((change, i) => <details key={change.path} open={live && i === changes.length - 1}>
      <summary title={change.path}><ChevronRight size={13} />
        <span>{change.path.split("/").pop()}<small>{change.path.includes("/") ? change.path.slice(0, change.path.lastIndexOf("/")) : ""}</small></span>
        <Counts changes={[change]} />
      </summary>
      <DiffView change={change} />
    </details>)}
  </section>;
}
