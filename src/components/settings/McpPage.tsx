import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { Trash2 } from "lucide-react";
import { useLang } from "../../app/i18n";
import { isTauri } from "../../app/updates";
import { parseSecrets, type McpServer } from "../../app/mcp";

type Check = { tools?: string[]; error?: string };

// Servers whose tools the lead agent may use. The engine starts them, this page only keeps the list.
export function McpPage({ busy: working }: { busy: boolean }) {
  const { t } = useLang();
  const [servers, setServers] = useState<McpServer[]>([]);
  const [checks, setChecks] = useState<Record<string, Check | "running">>({});
  const [confirm, setConfirm] = useState("");
  const [adding, setAdding] = useState(false);
  const [name, setName] = useState("");
  const [target, setTarget] = useState("");
  const [secrets, setSecrets] = useState("");
  const [problem, setProblem] = useState("");
  const [pending, setPending] = useState(false);
  const busy = working || pending;
  const problems: Record<string, string> = {
    name: t("mcpBadName"), target: t("mcpBadTarget"), secrets: t("mcpBadSecrets"), long: t("mcpLong"), exists: t("mcpExists"),
    start: t("mcpNoStart"), denied: t("mcpDenied"), reply: t("mcpNoReply"),
  };
  const explain = (error: unknown) => problems[String(error)] ?? t("mcpStorage");
  useEffect(() => {
    if (isTauri()) void invoke<McpServer[]>("mcp_list").then(setServers, e => setProblem(explain(e)));
  }, []);
  const change = async (command: string, args: Record<string, unknown>) => {
    setPending(true);
    setProblem("");
    try {
      setServers(await invoke<McpServer[]>(command, args));
      return true;
    } catch (e) { setProblem(explain(e)); return false; }
    finally { setPending(false); setConfirm(""); }
  };
  const check = async (id: string) => {
    setChecks(prev => ({ ...prev, [id]: "running" }));
    const result = await invoke<string[]>("mcp_check", { name: id }).then((tools): Check => ({ tools }), (e): Check => ({ error: explain(e) }));
    setChecks(prev => ({ ...prev, [id]: result }));
  };
  const close = () => { setAdding(false); setName(""); setTarget(""); setSecrets(""); setProblem(""); };
  const save = async () => {
    const values = parseSecrets(secrets);
    if (!values) return setProblem(t("mcpBadSecrets"));
    const id = name.trim();
    if (await change("mcp_save", { name: id, target, secrets: values })) { close(); void check(id); }
  };
  const status = (server: McpServer) => {
    const result = checks[server.name];
    if (!result) return server.target;
    if (result === "running") return t("checking");
    return result.error ?? (result.tools!.length ? t("mcpTools", { list: result.tools!.join(", ") }) : t("mcpNoTools"));
  };
  return <>
    <h3>{t("mcpPage")}</h3>
    <p className="sub">{t("mcpSub")}</p>
    {working && <p className="set-note">{t("mcpBusy")}</p>}
    {servers.length > 0 && <div className="set-group">{servers.map(server => <div className="set-row" key={server.name}>
      <div className="info">
        <div className="name">{server.name}</div>
        <div className="desc" role="status">{status(server)}</div>
      </div>
      {confirm === server.name ? <>
        <button type="button" className="set-btn" onClick={() => setConfirm("")}>{t("cancel")}</button>
        <button type="button" className="set-btn danger" disabled={busy} onClick={() => void change("mcp_change", { name: server.name, enabled: null })}>{t("mcpRemove")}</button>
      </> : <>
        <button type="button" className="set-btn" disabled={checks[server.name] === "running"} onClick={() => void check(server.name)}>{t("mcpCheck")}</button>
        <button type="button" aria-label={t("mcpEnabled") + " " + server.name} aria-pressed={server.enabled} disabled={busy}
          className={`switch${server.enabled ? " on" : ""}`} onClick={() => void change("mcp_change", { name: server.name, enabled: !server.enabled })} />
        <button type="button" className="pv-icon" disabled={busy} title={t("mcpRemove")} aria-label={t("mcpRemove") + " " + server.name}
          onClick={() => setConfirm(server.name)}><Trash2 size={15} /></button>
      </>}
    </div>)}</div>}
    {adding ? <form className="mcp-form" data-unsaved={!!(name || target || secrets) || undefined} onSubmit={e => { e.preventDefault(); if (!busy) void save(); }}>
      <label>{t("mcpName")}<input autoFocus className="key-input" value={name} disabled={busy} spellCheck={false} maxLength={30}
        placeholder="github" onChange={e => setName(e.target.value.toLowerCase())} /></label>
      <label>{t("mcpTarget")}<input className="key-input" value={target} disabled={busy} spellCheck={false}
        placeholder="npx -y @modelcontextprotocol/server-memory" onChange={e => setTarget(e.target.value)} /></label>
      <label>{t("mcpSecrets")}<textarea className="key-input" value={secrets} disabled={busy} spellCheck={false} rows={3} autoComplete="off"
        placeholder={/^https?:/i.test(target.trim()) ? "Authorization=Bearer ..." : "API_KEY=..."} onChange={e => setSecrets(e.target.value)} /></label>
      <p className="sub">{t("mcpStored")}</p>
      <div className="mcp-actions">
        <button type="button" className="set-btn" onClick={close}>{t("cancel")}</button>
        <button className="set-btn primary" disabled={busy || !name.trim() || !target.trim()}>{t("save")}</button>
      </div>
    </form> : <button type="button" className="set-btn mcp-add" disabled={busy || !isTauri()} onClick={() => { setProblem(""); setAdding(true); }}>{t("mcpAdd")}</button>}
    {problem && <p className="set-note" role="alert">{problem}</p>}
  </>;
}
