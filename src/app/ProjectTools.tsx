import { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { ArrowLeft, FileText, Folder, RefreshCw } from "lucide-react";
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
  const { lang } = useLang();
  const ru = lang === "ru";
  const title = {
    read: ru ? "Разрешить чтение проекта?" : "Allow project read?",
    share: ru ? "Отправить результат модели?" : "Share result with model?",
    write: ru ? "Сохранить изменения?" : "Save changes?",
    run: ru ? "Выполнить команду?" : "Run command?",
  };
  const confirm = {
    read: ru ? "Разрешить один раз" : "Allow once",
    share: ru ? "Отправить" : "Share",
    write: ru ? "Сохранить" : "Save",
    run: ru ? "Выполнить" : "Run",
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
      {prompt.native && <p>{prompt.model} · {ru
        ? "OpenCode передаст результат инструмента модели. Разрешение действует один раз."
        : "OpenCode will send the tool result to the model. Permission applies once."}</p>}
      {prompt.kind === "run" && <p>{ru
        ? "PowerShell получит права вашей учётной записи, включая доступ вне проекта."
        : "PowerShell runs with your account permissions, including access outside the project."}</p>}
      {prompt.kind === "share" && <p>{prompt.model}, {ru
        ? "Проверьте вывод на наличие личных данных и ключей."
        : "Check for private data and secrets before sharing."}</p>}
      <div className="preview-scroll">
        {prompt.before != null && <><b>{ru ? "Было" : "Before"}</b><pre>{prompt.before}</pre></>}
        {prompt.kind === "write" && <b>{ru ? "Станет" : "After"}</b>}
        <pre>{prompt.text || (ru ? "(пусто)" : "(empty)")}</pre>
      </div>
      <footer>
        <button className="set-btn" autoFocus onClick={() => decide(false)}>{ru ? "Остановить" : "Stop"}</button>
        <button className="set-btn primary" onClick={() => decide(true)}>{confirm[prompt.kind]}</button>
      </footer>
    </section>
  </div>;
  return { ask, dialog, pending, dismiss: () => { if (pending.current) decide(false); } };
}

export function FileBrowser({ root, revision }: { root: string; revision: number }) {
  const [path, setPath] = useState("");
  const [file, setFile] = useState("");
  const [content, setContent] = useState("");
  const [error, setError] = useState("");
  const [refresh, setRefresh] = useState(0);
  const { lang } = useLang();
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
  return <section className="file-browser">
    <div className="file-nav">
      <button type="button" className="tb-icon" disabled={!path && !file} aria-label={lang === "ru" ? "Назад" : "Back"}
        onClick={() => file ? setFile("") : setPath(path.split("/").slice(0, -2).map(p => p + "/").join(""))}>
        <ArrowLeft size={15}/>
      </button>
      <span title={root}>{path + file || (lang === "ru" ? "Файлы" : "Files")}</span>
      <button className="tb-icon" aria-label={lang === "ru" ? "Обновить" : "Refresh"} onClick={() => setRefresh(n => n + 1)}>
        <RefreshCw size={14}/>
      </button>
    </div>
    {error ? <p role="alert">{error}</p> : file ? <pre>{content}</pre> :
      content.split("\n").filter(Boolean).map(name => {
        const folder = name.endsWith("/");
        return <button className="file-entry" key={name} onClick={() => folder ? setPath(path + name) : setFile(name)}>
          {folder ? <Folder size={14}/> : <FileText size={14}/>}<span>{name}</span>
        </button>;
      })}
  </section>;
}
