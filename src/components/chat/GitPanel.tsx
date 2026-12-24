import { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { ChevronRight, GitBranch, RefreshCw } from "lucide-react";
import { diffLines } from "../../app/diff";
import { chosen, type GitChanges, type GitFile, lineNote, picked, readGit } from "../../app/git";
import { useLang } from "../../app/i18n";
import { serverProblem } from "../../app/remote";
import { DiffView } from "./Changes";

type I18nKey = Parameters<ReturnType<typeof useLang>["t"]>[0];
type Note = (text: string, source: string) => void;
const act = (root: string, action: object) => invoke<string | null>("project_action", { root, action });
const STATES = { new: "gitNew", changed: "gitChanged", deleted: "gitDeleted", conflict: "gitConflict" } as const;

function problem(error: unknown): I18nKey | undefined {
  if (error === "git_missing") return "gitMissing";
  if (error === "git_filter") return "gitFilter";
  if (/^(Restricted name|Expected |Links are not)/.test(String(error))) return "gitNoPreview";
  return serverProblem(error);
}

function FileDiff({ root, file, stamp, onNote }: { root: string; file: GitFile; stamp: number; onNote: Note }) {
  const { t } = useLang();
  const [change, setChange] = useState<ReturnType<typeof diffLines>>();
  const [error, setError] = useState("");
  useEffect(() => {
    let active = true;
    // One after another: on a server each request is a login.
    void (async () => {
      try {
        const before = await act(root, { tool: "original", path: file.path }) ?? "";
        const after = file.state === "deleted" ? "" : await act(root, { tool: "read", path: file.path }) ?? "";
        if (active) { setChange(diffLines(file.path, before, after)); setError(""); }
      } catch (e) {
        const known = problem(e);
        if (active) setError(known ? t(known) : String(e));
      }
    })();
    return () => { active = false; };
  }, [root, file.path, file.state, stamp]);
  if (error) return <p role="alert">{error}</p>;
  if (!change) return <p role="status">{t("checking")}</p>;
  if (!change.lines.length) return <p role="status">{t("gitSame")}</p>;
  return <DiffView change={change} at={change.at} onLine={i => { const note = lineNote(change, i); onNote(note.text, note.source); }} />;
}

export function GitPanel({ root, revision, onNote }: { root: string; revision: number; onNote: Note }) {
  const { t } = useLang();
  const [all, setAll] = useState<GitChanges | null>();
  const [error, setError] = useState("");
  const [stamp, setStamp] = useState(0);
  const [picks, setPicks] = useState<Record<string, boolean>>({});
  const [open, setOpen] = useState<Record<string, boolean>>({});
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<{ text: string; bad?: boolean }>();
  const request = useRef(0);
  const show = (e: unknown) => { const known = problem(e); return known ? t(known) : String(e); };
  const load = async () => {
    const id = ++request.current;
    try {
      const next = readGit(await act(root, { tool: "changes" }));
      if (id === request.current) { setAll(next); setError(""); setStamp(id); }
    } catch (e) { if (id === request.current) setError(show(e)); }
  };
  // The agent may save many files in a row.
  useEffect(() => {
    const timer = setTimeout(() => void load(), 400);
    return () => { clearTimeout(timer); request.current++; };
  }, [root, revision]);
  const paths = all ? chosen(all.files, picks) : [];
  const commit = async () => {
    if (busy || !paths.length || !message.trim()) return;
    setBusy(true);
    setNote(undefined);
    try {
      const id = await act(root, { tool: "commit", message, paths });
      setMessage("");
      setPicks({});
      setNote({ text: t("gitDone", { id: id ?? "" }) });
    } catch (e) { setNote({ text: show(e), bad: true }); }
    await load();
    setBusy(false);
  };
  return <section className="git-panel">
    <div className="file-nav">
      <GitBranch size={14} /><span title={all?.branch}>{all?.branch || t("gitTab")}</span>
      <button type="button" className="tb-icon" aria-label={t("refresh")} onClick={() => void load()}><RefreshCw size={14} /></button>
    </div>
    {error ? <p role="alert">{error}</p>
      : all === undefined ? <p role="status">{t("checking")}</p>
      : all === null ? <p role="status">{t("gitNone")}</p>
      : !all.files.length ? <p role="status">{t("gitClean")}</p>
      : <div className="git-files">
        {all.files.map(file => {
          const name = file.path.split("/").pop(), folder = file.path.split("/").slice(0, -1).join("/");
          return <div className="git-file" key={file.path}>
            <div className="git-row">
              <input type="checkbox" aria-label={t("gitPick", { file: file.path })} disabled={busy || file.state === "conflict"}
                checked={picked(file, picks)} onChange={e => setPicks(prev => ({ ...prev, [file.path]: e.target.checked }))} />
              <button type="button" aria-expanded={!!open[file.path]} title={file.path}
                onClick={() => setOpen(prev => ({ ...prev, [file.path]: !prev[file.path] }))}>
                <ChevronRight size={13} /><span>{name}<small>{folder}</small></span>
                <small className={"git-state " + (file.secret ? "secret" : file.state)}>{t(file.secret ? "gitSecret" : STATES[file.state])}</small>
              </button>
            </div>
            {open[file.path] && <FileDiff root={root} file={file} stamp={stamp} onNote={onNote} />}
          </div>;
        })}
        {all.more > 0 && <p>{t("gitMore", { count: all.more })}</p>}
      </div>}
    {note && <p className="git-note" role={note.bad ? "alert" : "status"}>{note.text}</p>}
    {!error && !!all?.files.length && <form className="git-commit" onSubmit={e => { e.preventDefault(); void commit(); }}>
      <textarea className="key-input" rows={2} maxLength={3000} value={message} disabled={busy} aria-label={t("gitMessage")} placeholder={t("gitMessage")}
        onChange={e => setMessage(e.target.value)} onKeyDown={e => { if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) { e.preventDefault(); void commit(); } }} />
      <footer><small>{t("gitChosen", { count: paths.length })}</small>
        <button className="set-btn primary" disabled={busy || !paths.length || !message.trim()}>{t(busy ? "gitBusy" : "gitCommit")}</button></footer>
    </form>}
  </section>;
}
