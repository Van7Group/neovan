import { memo, useEffect, useMemo, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { Search, ArrowLeft, FileText, Folder, RefreshCw } from "lucide-react";
import type { Approval } from "./agent";
import { AskQueue } from "./askQueue";
import { useLang } from "./i18n";
import { diffFile, type FileChange } from "./diff";
import { fileProblem, place, serverProblem } from "./remote";
import { Counts, DiffView } from "../components/chat/Changes";
import { FocusHome } from "../components/ui/Confirm";
import { QuestionDialog } from "../components/chat/QuestionDialog";
import type { Question, Reply } from "./questions";

type Prompt = Approval & { root: string; model: string; always?: () => void };
type Form = { kind: "question"; id: string; questions: Question[]; chat: string };

export function useApproval() {
  const [{ shown, turn }, setShown] = useState<{ shown: Prompt | Form | null; turn: number }>({ shown: null, turn: 0 });
  const form = shown?.kind === "question" ? shown : null, prompt = shown?.kind === "question" ? null : shown;
  // Kept for presence checks in App shortcuts.
  const pending = useRef(false);
  const queue = useState(() => new AskQueue<Prompt | Form, Reply>(next => {
    pending.current = !!next;
    // Every question gets buttons of its own, so a second press cannot land on the next one.
    setShown(old => ({ shown: next, turn: old.turn + 1 }));
  }))[0];
  const answer = (allow: boolean, reply?: Reply) => queue.answer(allow, reply);
  // "always" raises the access of this chat, so the same question is not asked again.
  const ask = (root: string, model: string, action: Approval, always?: () => void, owner?: string) =>
    new Promise<boolean>(resolve => queue.ask({ ...action, root, model, always }, resolve, owner));
  // Questions of the agent wait in the same queue. No reply means the chat was stopped.
  const askUser = (questions: Question[], chat: string, owner?: string) =>
    new Promise<Reply | undefined>(resolve => queue.ask({ kind: "question", id: crypto.randomUUID(), questions, chat },
      (allow, reply) => resolve(allow ? reply ?? {} : undefined), owner));
  // Deny every queued question of one chat (its Stop button or a finished run).
  const dismiss = (owner?: string) => queue.dismiss(owner);
  const { t } = useLang();
  const title = {
    read: t("allowRead"),
    share: t("shareResult"),
    write: t("saveEdit"),
    run: t("runCommand"),
    web: t("allowWeb"),
    mcp: t("allowMcp"),
    site: t("allowSite"),
  };
  const confirm = {
    read: t("once"),
    share: t("share"),
    write: t("save"),
    run: t("run"),
    web: t("once"),
    mcp: t("once"),
    site: t("once"),
  };
  const card = form ? <QuestionDialog key={form.id} questions={form.questions} chat={form.chat} onReply={reply => answer(true, reply)} onStop={() => answer(false)} /> : prompt && <section key={turn} className="approval" role="alertdialog" aria-modal="true" aria-labelledby="approval-title"
      onKeyDown={e => {
        if (e.repeat && (e.key === "Enter" || e.key === " " || e.key === "Escape")) return e.preventDefault();
        if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); answer(false); }
        if (e.key === "Tab") {
          e.preventDefault();
          const all = [...e.currentTarget.querySelectorAll("button")];
          const at = all.indexOf(document.activeElement as HTMLButtonElement);
          all[(at + (e.shiftKey ? all.length - 1 : 1)) % all.length].focus();
        } }}>
      <h3 id="approval-title">{title[prompt.kind]}</h3>
      <div className="project-path">{prompt.root}</div>
      <strong>{prompt.label}</strong>
      {prompt.native && <p>{prompt.model}. {t("nativeNote")}</p>}
      {prompt.kind === "run" && <p>{place(prompt.root) ? t("serverShellNote", { host: place(prompt.root)!.host }) : t("shellNote")}</p>}
      {prompt.kind === "web" && <p>{t("webNote")}</p>}
      {prompt.kind === "mcp" && <p>{t("mcpNote")}</p>}
      {prompt.kind === "site" && <p>{t("siteNote")}</p>}
      {prompt.kind === "share" && <p>{prompt.model}, {t("privateNote")}</p>}
      <div className="preview-scroll">
        {prompt.changes?.length ? prompt.changes.map(change => <div key={change.path}><strong>{change.path}</strong> <Counts changes={[change]} /><DiffView change={change} /></div>)
          : prompt.kind === "write" && prompt.before != null
          ? <DiffView change={diffFile(prompt.label, prompt.before, prompt.text)} />
          : <pre>{prompt.text || (t("blank"))}</pre>}
      </div>
      <footer>
        <button className="set-btn" autoFocus onClick={() => answer(false)}>{t("stop")}</button>
        {prompt.always && ["write", "run", "web", "mcp", "site"].includes(prompt.kind) && <button className="set-btn"
          title={prompt.kind === "write" ? t("autoDesc") : prompt.kind === "run" ? t("fullDesc") : undefined}
          onClick={() => { const always = prompt.always; if (answer(true)) always?.(); }}>{t(prompt.kind === "write" ? "allowEdits" : prompt.kind === "run" ? "allowEverything" : "allowInChat")}</button>}
        <button className="set-btn primary" onClick={() => answer(true)}>{confirm[prompt.kind]}</button>
      </footer>
    </section>;
  const dialog = card && <FocusHome className="approval-backdrop">{card}</FocusHome>;
  return { ask, askUser, dialog, pending, dismiss };
}

export const FileBrowser = memo(function FileBrowser({ root, revision, changes = [] }: { root: string; revision: number; changes?: FileChange[] }) {
  const [path, setPath] = useState("");
  const [query, setQuery] = useState("");
  const [file, setFile] = useState("");
  const [content, setContent] = useState<string>();
  const [error, setError] = useState("");
  const [refresh, setRefresh] = useState(0);
  const { lang, t } = useLang();
  useEffect(() => { setQuery(""); }, [path]);
  useEffect(() => {
    let active = true;
    setContent(undefined);
    setError("");
    const action = { tool: file ? "read" : "list", path: path + file || "." };
    invoke<string | null>("project_action", { root, action })
      .then(text => { if (active) setContent(text ?? ""); })
      .catch(e => { const known = serverProblem(e) ?? fileProblem(e); if (active) setError(known ? t(known) : String(e)); });
    return () => { active = false; };
  }, [root, path, file, refresh, revision]);
  // A pressed row is gone once the folder or the file opens. The focus goes to "back", and on the way back
  // to the row it came from. Undefined means there is nothing to move.
  const box = useRef<HTMLElement>(null), from = useRef<string>(undefined);
  const open = (name: string) => { from.current = ""; if (name.endsWith("/")) setPath(path + name); else setFile(name); };
  const leave = () => { from.current = path + file; if (file) setFile(""); else setPath(path.split("/").slice(0, -2).map(p => p + "/").join("")); };
  useEffect(() => {
    if (from.current === undefined || (from.current && content === undefined && !error)) return;
    const row = from.current && [...box.current?.querySelectorAll<HTMLElement>(".file-entry") ?? []].find(el => el.title === from.current);
    from.current = undefined;
    (row || box.current?.querySelector<HTMLElement>(".file-nav button:enabled"))?.focus();
  }, [content, error]);
  const sorted = useMemo(() => {
    if (file || !content) return [];
    const byName = new Intl.Collator(lang, {numeric:true});
    return content.split("\n").filter(Boolean)
      .sort((a,b) => Number(b.endsWith("/")) - Number(a.endsWith("/")) || byName.compare(a,b));
  }, [file, content, lang]);
  const entries = useMemo(() => {
    const filter = query.trim().toLowerCase();
    return filter ? sorted.filter(name => name.toLowerCase().includes(filter)) : sorted;
  }, [sorted,query]);
  return <section className="file-browser" ref={box}>
    <div className="file-nav">
      <button type="button" className="tb-icon" disabled={!path && !file} aria-label={t("back")}
        onClick={leave}>
        <ArrowLeft size={15}/>
      </button>
      <span title={root}>{path + file || t("filesLabel")}</span>
      <button className="tb-icon" aria-label={t("refresh")} onClick={() => setRefresh(n => n + 1)}>
        <RefreshCw size={14}/>
      </button>
    </div>
    {!file && <label className="pv-search"><Search size={14}/><input type="search" aria-label={t("filterFiles")} placeholder={t("filterFiles")} value={query} onChange={e=>setQuery(e.target.value)}/><small>{entries.length}</small></label>}
    {error ? <p role="alert">{error}</p>
      : content === undefined ? <p role="status">{t("checking")}</p>
      : !file && !entries.length ? <p role="status">{t(query.trim() ? "noMatches" : "emptyFolder")}</p>
      : file ? <>{changes.filter(c => c.path === path + file).map(c => <DiffView key={c.path} change={c} />)}{content ? <pre>{content}</pre> : <p role="status">{t("emptyFile")}</p>}</> :
      entries.map(name => {
        const folder = name.endsWith("/");
        const here = changes.filter(c => folder ? c.path.startsWith(path + name) : c.path === path + name);
        return <button className="file-entry" title={path + name} key={name} onClick={() => open(name)}>
          {folder ? <Folder size={14}/> : <FileText size={14}/>}<span>{name}</span>
          {here.length > 0 && <Counts changes={here} />}
        </button>;
      })}
  </section>;
});
