import { ChevronRight, FilePen } from "lucide-react";
import type { FileChange } from "../../app/diff";
import { useLang } from "../../app/i18n";

export function Counts({ changes }: { changes: FileChange[] }) {
  const sum = (key: "added" | "removed") => changes.reduce((n, c) => n + c[key], 0);
  return <span className="diff-counts"><b>+{sum("added")}</b><i>-{sum("removed")}</i></span>;
}

export function DiffView({ change }: { change: FileChange }) {
  const { t } = useLang();
  return <div className="diff" role="figure" aria-label={change.path}>
    {change.lines.map((line, i) => line === "@" ? <div key={i} className="diff-gap" />
      : <div key={i} className={line[0] === "+" ? "add" : line[0] === "-" ? "del" : ""}><span>{line[0]}</span>{line.slice(1) || " "}</div>)}
    {change.cut && <small>{t("diffCut")}</small>}
  </div>;
}

export function ChangeList({ changes, title = true, live = false }: { changes: FileChange[]; title?: boolean; live?: boolean }) {
  const { t } = useLang();
  return <section className="changes">
    {title && <header><FilePen size={14} /><strong>{t("changedFiles")}</strong><Counts changes={changes} /></header>}
    {changes.map((change, i) => <details key={change.path} open={live && i === changes.length - 1}>
      <summary title={change.path}><ChevronRight size={13} />
        <span>{change.path.split("/").pop()}<small>{change.path.includes("/") ? change.path.slice(0, change.path.lastIndexOf("/")) : ""}</small></span>
        <Counts changes={[change]} />
      </summary>
      <DiffView change={change} />
    </details>)}
  </section>;
}
