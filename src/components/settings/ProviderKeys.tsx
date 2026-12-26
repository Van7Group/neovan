import { useState } from "react";
import { ExternalLink, RefreshCw, Search, Server, Trash2 } from "lucide-react";
import { useLang } from "../../app/i18n";
import { Confirm, FocusForm } from "../ui/Confirm";
import type { Provider } from "../../app/useProvider";
import { FREE_PROVIDERS, PROVIDER_LIST, findProviders, providerInfo, restProviders, type ProviderInfo } from "../../app/providerList";

// The names of the files are the ids of the providers. A provider without a file shows its first letter.
export function ProviderIcon({ info }: { info: ProviderInfo }) {
  const [missing, setMissing] = useState(false);
  return <span className="prov-logo" aria-hidden="true">{missing ? info.name[0]?.toUpperCase()
    : <img src={"/providers/" + info.id + ".png"} alt="" loading="lazy" onError={() => setMissing(true)} />}</span>;
}

const SERVER_PROBLEMS = { address: "serverBadAddress", insecure: "serverInsecure", offline: "serverOffline", denied: "serverDenied",
  needkey: "serverNeedKey", list: "serverNoList", model: "serverBadModel", key: "keyFormat", busy: "keyBusy" } as const;
const serverProblem = (word: string) => Object.hasOwn(SERVER_PROBLEMS, word) ? SERVER_PROBLEMS[word as keyof typeof SERVER_PROBLEMS] : "keyStorage";

// An address and a key are enough. The model name is asked for only when the server hides its list.
function OwnServerForm({ provider, busy }: { provider: Provider; busy: boolean }) {
  const { t } = useLang();
  const [open, setOpen] = useState(false);
  const [address, setAddress] = useState("");
  const [key, setKey] = useState("");
  const [model, setModel] = useState("");
  const [asksModel, setAsksModel] = useState(false);
  const [problem, setProblem] = useState("");
  const [done, setDone] = useState(0);
  const [checking, setChecking] = useState(false);
  const close = () => { setOpen(false); setAddress(""); setKey(""); setModel(""); setAsksModel(false); setProblem(""); };
  const connect = async () => {
    if (busy || checking || !address.trim()) return;
    setChecking(true);
    setProblem("");
    const result = await provider.addServer(address, key.trim() || undefined, model.trim() || undefined).catch(() => "storage");
    setChecking(false);
    if (typeof result === "number") { setDone(result); return close(); }
    if (result === "list") setAsksModel(true);
    setProblem(t(serverProblem(result)));
  };
  return <div className="set-group">
    <div className="set-row prov-row">
      <span className="prov-logo" aria-hidden="true"><Server size={18} /></span>
      <div className="info">
        <div className="name">{t("ownServer")}</div>
        <div className="desc">{t("ownServerSub")}</div>
      </div>
      <button type="button" className="set-btn" aria-expanded={open} disabled={busy || checking}
        onClick={() => { setDone(0); if (open) close(); else setOpen(true); }}>{t(open ? "cancel" : "connect")}</button>
      {open && <FocusForm className="prov-form server-form" data-unsaved={!!(address || key) || undefined} onSubmit={e => { e.preventDefault(); void connect(); }}>
        <label>{t("serverAddress")}
          <input autoFocus className="key-input" autoComplete="off" spellCheck={false} value={address} disabled={checking}
            onChange={e => { setAddress(e.target.value); setProblem(""); }} placeholder="https://api.example.com/v1" />
          <small>{t("serverAddressHint")}</small></label>
        <label>{t("ownServerKey")}
          <input className="key-input" type="password" autoComplete="off" spellCheck={false} value={key} disabled={checking}
            onChange={e => { setKey(e.target.value); setProblem(""); }} />
          <small>{t("serverKeyHint")}</small></label>
        {asksModel && <label>{t("serverModel")}
          <input className="key-input" autoComplete="off" spellCheck={false} value={model} disabled={checking} onChange={e => setModel(e.target.value)} /></label>}
        {problem && <p role="alert">{problem}</p>}
        <button className="set-btn primary" disabled={busy || checking || !address.trim()}>{t(checking ? "serverChecking" : "serverCheck")}</button>
      </FocusForm>}
    </div>
    {done > 0 && <div className="set-row key-state ready" role="status">{t("serverAdded", { count: done })}</div>}
  </div>;
}

// Connect any provider the bundled engine knows. The key goes to Windows Credential Manager.
export function ProviderKeys({ provider }: { provider: Provider }) {
  const { t } = useLang();
  const { providerIds, providerCounts, setProviderKey, servers, refreshServer, working, checkingLocal } = provider;
  const [open, setOpen] = useState("");
  const [query, setQuery] = useState("");
  const [draft, setDraft] = useState("");
  const [confirm, setConfirm] = useState("");
  const [problem, setProblem] = useState("");
  const [pending, setPending] = useState(false);
  const [updated, setUpdated] = useState("");
  const busy = working || checkingLocal || pending;
  const free = new Map(FREE_PROVIDERS.map(p => [p.id, p]));
  const change = async (id: string, key: string | null) => {
    setPending(true);
    setProblem("");
    const error = await setProviderKey(id, key).catch(() => "storage");
    setPending(false);
    setConfirm("");
    if (error) return setProblem(t(error === "key" ? "keyFormat" : error === "busy" ? "keyBusy" : error === "provider" ? "keyProvider" : "keyStorage"));
    setOpen("");
    setDraft("");
    setQuery("");
  };
  const update = async (id: string) => {
    setPending(true);
    setUpdated("");
    const result = await refreshServer(id).catch(() => "storage");
    setPending(false);
    setUpdated(id + " " + (typeof result === "number" ? t("serverUpdated", { count: result }) : t(serverProblem(result))));
  };
  const known = (id: string): ProviderInfo => servers[id] ? { id, name: servers[id].name, docs: "", local: false } : providerInfo(id);
  const select = (id: string) => { setConfirm(""); setOpen(open === id ? "" : id); setDraft(""); setProblem(""); };
  const row = (info: ProviderInfo) => {
    const offer = free.get(info.id);
    const connected = providerIds.includes(info.id);
    const site = offer?.keys ?? info.docs;
    return <div className="set-row prov-row" key={info.id}>
      <ProviderIcon info={info} />
      <div className="info">
        <div className="name">{info.name}
          {offer && <span className="free-tag">{t(info.id === "nvidia" ? "devAccess" : offer.kind === "credit" ? "freeCredit" : offer.kind === "plan" ? "freePlan" : "freeModels")}</span>}
          {info.local && <span className="free-tag">{t("localServer")}</span>}
        </div>
        {offer && <div className="desc">
          {info.id === "google" && t("googleNote") + " "}
          <a href={offer.source} target="_blank" rel="noreferrer">{t("sourceLink")}</a></div>}
        {servers[info.id] && <div className="desc">{t("serverInfo", { host: servers[info.id].base, count: servers[info.id].models })}</div>}
        {updated.startsWith(info.id + " ") && <div className="desc" role="status">{updated.slice(info.id.length + 1)}</div>}
      </div>
      {confirm === info.id
        ? <Confirm label={t("disconnect")} disabled={busy} onCancel={() => setConfirm("")} onConfirm={() => void change(info.id, null)} />
        : connected ? <>
        <span className="key-state ready">{t("connected")}{(providerCounts[info.id] ?? 0) > 1 && <span className="pv-count">{providerCounts[info.id]}</span>}</span>
        {servers[info.id] && <button className="pv-icon" disabled={busy} title={t("serverUpdate")} aria-label={t("serverUpdate") + " " + info.name}
          onClick={() => void update(info.id)}><RefreshCw size={15} /></button>}
        {!info.local && <button className="set-btn" aria-expanded={open === info.id} disabled={busy} onClick={() => select(info.id)}>{t("addKey")}</button>}
        <button className="pv-icon" disabled={busy} title={t("disconnect")} aria-label={t("disconnect") + " " + info.name}
          onClick={() => { select(""); setConfirm(info.id); }}><Trash2 size={15} /></button>
      </> : <button className="set-btn" disabled={busy} aria-expanded={open === info.id}
        onClick={() => {
          if (info.local) { select(""); void change(info.id, "local"); }
          else select(info.id);
        }}>{t("connect")}</button>}
      {open === info.id && <FocusForm className="prov-form" data-unsaved={!!draft || undefined} onSubmit={e => { e.preventDefault(); if (!busy && draft.trim()) void change(info.id, draft.trim()); }}>
        {site && <a className="set-btn" href={site} target="_blank" rel="noreferrer"><ExternalLink size={13} />{t(offer ? "getKey" : "openDocs")}</a>}
        <input autoFocus className="key-input" type="password" autoComplete="off" spellCheck={false} value={draft} disabled={busy}
          onChange={e => { setDraft(e.target.value); setProblem(""); }} placeholder={t("pasteKey")} aria-label={t("pasteKey")} />
        <button className="set-btn primary" disabled={busy || !draft.trim()}>{t("save")}</button>
        {problem && <p role="alert">{problem}</p>}
      </FocusForm>}
    </div>;
  };
  const searching = !!query.trim();
  const results = searching ? findProviders(query) : [];
  const rest = restProviders(providerIds);
  return <>
    <h4 className="prov-title">{t("freeProviders")}</h4>
    <p className="sub">{t("freeProvidersSub")}</p>
    <div className="set-group provider-search">
      <label className="pv-search"><Search size={15} />
        <input type="search" value={query} disabled={pending} aria-label={t("allProviders")}
          onChange={e => { select(""); setQuery(e.target.value); }} placeholder={t("findProvider", { count: PROVIDER_LIST.length })} />
      </label>
      {results.map(row)}
      {searching && !results.length && <div role="status" className="set-row pv-muted">{t("noMatches")}</div>}
    </div>
    <OwnServerForm provider={provider} busy={busy} />
    {problem && !open && <p className="set-note" role="alert">{problem}</p>}
    {!searching && providerIds.length > 0 && <>
      <h4 className="prov-title">{t("yourProviders")}</h4>
      <div className="set-group">{providerIds.map(id => row(known(id)))}</div>
    </>}
    <p className="sub">{t("keysStored")}</p>
    {!searching && <>
      <h4 className="prov-title">{t("everyProvider")}<span className="pv-count">{rest.length}</span></h4>
      <div className="set-group prov-all">{rest.map(row)}</div>
    </>}
  </>;
}
