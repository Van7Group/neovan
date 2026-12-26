import { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { ArrowUp, Folder, Server } from "lucide-react";
import { useLang } from "../../app/i18n";
import { place, serverProblem } from "../../app/remote";
import { openModal } from "../ui/modal";

const LAST = "neovan.serverFolder";
const clean = (path: string) => "/" + path.split("/").filter(Boolean).join("/");

// Chooses a folder on a server from the user's own ssh settings.
export function ServerDialog({ start, onPick, onClose }: { start?: string; onPick: (root: string) => void; onClose: () => void }) {
  const { lang, t } = useLang();
  const dialog = useRef<HTMLDialogElement>(null);
  const [hosts, setHosts] = useState<string[]>();
  const [host, setHost] = useState("");
  const [path, setPath] = useState("/");
  const [typed, setTyped] = useState("/");
  const [folders, setFolders] = useState<string[]>();
  const [error, setError] = useState("");
  const [asking, setAsking] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const words = (e: unknown) => { const key = serverProblem(e); return key ? t(key) : String(e); };
  const go = (to: string) => { setPath(clean(to)); setTyped(clean(to)); };

  useEffect(() => {
    const back = openModal(dialog.current);
    const saved = place(start) ?? place(localStorage.getItem(LAST) ?? "");
    let active = true;
    invoke<string[]>("remote_hosts").then(names => {
      if (!active) return;
      setHosts(names);
      if (saved && names.includes(saved.host)) { setHost(saved.host); go(start ? saved.dir : saved.dir.replace(/\/[^/]+$/, "")); }
    }, e => { if (active) { setHosts([]); setError(words(e)); } });
    return () => { active = false; back(); };
  }, []);

  useEffect(() => {
    if (!host) return;
    let active = true;
    setFolders(undefined);
    setError("");
    invoke<string[]>("remote_folders", { host, path })
      .then(names => { if (active) setFolders(names); }, e => { if (active) setError(words(e)); });
    return () => { active = false; };
  }, [host, path, attempt]);

  const open = async () => {
    setAsking(true);
    setError("");
    try {
      const root = await invoke<string | null>("pick_remote", { host, path, lang });
      if (!root) return;
      try { localStorage.setItem(LAST, root); } catch { /* the next choice starts at the top */ }
      onPick(root);
    } catch (e) { setError(words(e)); }
    finally { setAsking(false); }
  };

  return <dialog className="remove-project server-dialog" ref={dialog} aria-labelledby="server-title"
    onCancel={e => { e.preventDefault(); if (!asking) onClose(); }}>
    <h3 id="server-title">{t("openServer")}</h3>
    {hosts && !hosts.length ? <p>{t("noServers")}</p> : <>
      <div className="server-hosts" role="group" aria-label={t("server")}>
        {hosts?.map(name => <button key={name} type="button" className="set-btn" aria-pressed={name === host} disabled={asking}
          onClick={() => { if (name !== host) { setHost(name); go("/"); } }}><Server size={14}/>{name}</button>)}
      </div>
      {host ? <>
        <form className="server-path" onSubmit={e => { e.preventDefault(); go(typed); setAttempt(n => n + 1); }}>
          <button type="button" className="tb-icon" disabled={path === "/" || asking} aria-label={t("parentFolder")}
            onClick={() => go(path.replace(/\/[^/]+$/, ""))}><ArrowUp size={15}/></button>
          <input value={typed} aria-label={t("folderPath")} spellCheck={false} disabled={asking} onChange={e => setTyped(e.target.value)} />
        </form>
        <div className="server-folders">
          {error ? <p role="alert">{error}</p>
            : !folders ? <p role="status">{t("serverConnecting")}</p>
            : !folders.length ? <p role="status">{t("noFolders")}</p>
            : folders.map(name => <button type="button" className="file-entry" key={name} disabled={asking}
              onClick={() => go(path + "/" + name)}><Folder size={14}/><span>{name}</span></button>)}
        </div>
      </> : <p>{hosts ? t("chooseServer") : t("checking")}</p>}
      <p>{t("serverNote")}</p>
    </>}
    <footer>
      <button type="button" className="set-btn" disabled={asking} onClick={onClose}>{t("cancel")}</button>
      <button type="button" className="set-btn primary" disabled={!host || path === "/" || !folders || !!error || asking || clean(typed) !== path}
        onClick={() => void open()}>{t("openThisFolder")}</button>
    </footer>
  </dialog>;
}
