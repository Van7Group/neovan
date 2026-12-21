import { memo, useEffect, useMemo, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { Search, ArrowLeft, FileText, Folder, RefreshCw } from "lucide-react";
import type { Approval } from "./agent";
import { useLang } from "./i18n";

export function useApproval() {
  const [prompt, setPrompt] = useState<(Approval & { root: string; model: string }) | null>(null);
  const pending = useRef<((allow: boolean) => void) | null>(null);
  const decide = (allow: boolean) => {
    pending.current?.(allow);
    pending.current = null;
    setPrompt(null);
  };
  const ask = (root: string, model: string, action: Approval) => new Promise<boolean>(resolve => {
    pending.current = resolve;
    setPrompt({ ...action, root, model });
  });
  const { t } = useLang();
  const title = {
    read: t("allowRead"),
    share: t("shareResult"),
    write: t("saveEdit"),
    run: t("runCommand"),
  };
  const confirm = {
    read: t("once"),
    share: t("share"),
    write: t("save"),
    run: t("run"),
  };
  const dialog = prompt && <div className="approval-backdrop">
    <section className="approval" role="alertdialog" aria-modal="true" aria-labelledby="approval-title"
      onKeyDown={e => { if (e.key === "Escape") decide(false);
        if (e.key === "Tab") {
          e.preventDefault();
          const [deny, allow] = e.currentTarget.querySelectorAll("button");
          (document.activeElement === deny ? allow : deny).focus();
        } }}>
      <h3 id="approval-title">{title[prompt.kind]}</h3>
      <div className="project-path">{prompt.root}</div>
      <strong>{prompt.label}</strong>
      {prompt.native && <p>{prompt.model}. {t("nativeNote")}</p>}
      {prompt.kind === "run" && <p>{t("shellNote")}</p>}
      {prompt.kind === "share" && <p>{prompt.model}, {t("privateNote")}</p>}
      <div className="preview-scroll">
        {prompt.before != null && <><b>{t("before")}</b><pre>{prompt.before}</pre></>}
        {prompt.kind === "write" && <b>{t("after")}</b>}
        <pre>{prompt.text || (t("blank"))}</pre>
      </div>
      <footer>
        <button className="set-btn" autoFocus onClick={() => decide(false)}>{t("stop")}</button>
        <button className="set-btn primary" onClick={() => decide(true)}>{confirm[prompt.kind]}</button>
      </footer>
    </section>
  </div>;
  return { ask, dialog, pending, dismiss: () => { if (pending.current) decide(false); } };
}

export const FileBrowser = memo(function FileBrowser({ root, revision }: { root: string; revision: number }) {
  const [path, setPath] = useState("");
  const [query, setQuery] = useState("");
  const [file, setFile] = useState("");
  const [content, setContent] = useState("");
  const [error, setError] = useState("");
  const [refresh, setRefresh] = useState(0);
  const { lang, t } = useLang();
  useEffect(() => { setQuery(""); }, [path]);
  useEffect(() => {
    let active = true;
    setContent("");
    setError("");
    const action = { tool: file ? "read" : "list", path: path + file || "." };
    invoke<string | null>("project_action", { root, action })
      .then(text => { if (active) setContent(text ?? ""); })
      .catch(e => { if (active) setError(String(e)); });
    return () => { active = false; };
  }, [root, path, file, refresh, revision]);
  const sorted = useMemo(() => {
    if (file) return [];
    const byName = new Intl.Collator(lang, {numeric:true});
    return content.split("\n").filter(Boolean)
      .sort((a,b) => Number(b.endsWith("/")) - Number(a.endsWith("/")) || byName.compare(a,b));
  }, [file, content, lang]);
  const entries = useMemo(() => {
    const filter = query.toLowerCase();
    return filter ? sorted.filter(name => name.toLowerCase().includes(filter)) : sorted;
  }, [sorted,query]);
  return <section className="file-browser">
    <div className="file-nav">
      <button type="button" className="tb-icon" disabled={!path && !file} aria-label={t("back")}
        onClick={() => file ? setFile("") : setPath(path.split("/").slice(0, -2).map(p => p + "/").join(""))}>
        <ArrowLeft size={15}/>
      </button>
      <span title={root}>{path + file || t("filesLabel")}</span>
      <button className="tb-icon" aria-label={t("refresh")} onClick={() => setRefresh(n => n + 1)}>
        <RefreshCw size={14}/>
      </button>
    </div>
    {!file && <label className="pv-search"><Search size={14}/><input placeholder={t("filterFiles")} value={query} onChange={e=>setQuery(e.target.value)}/><small>{entries.length}</small></label>}
    {!file && query && !entries.length && <p>{t("noMatches")}</p>}
    {error ? <p role="alert">{error}</p> : file ? <pre>{content}</pre> :
      entries.map(name => {
        const folder = name.endsWith("/");
        return <button className="file-entry" title={path + name} key={name} onClick={() => folder ? setPath(path + name) : setFile(name)}>
          {folder ? <Folder size={14}/> : <FileText size={14}/>}<span>{name}</span>
        </button>;
      })}
  </section>;
});
