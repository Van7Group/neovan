import { useState } from "react";
import { ExternalLink, Search, Trash2 } from "lucide-react";
import { useLang } from "../../app/i18n";
import type { Provider } from "../../app/useProvider";
import { FREE_PROVIDERS, findProviders, providerInfo, type ProviderInfo } from "../../app/providerList";

// Connect any provider the bundled engine knows. The key goes to Windows Credential Manager.
export function ProviderKeys({ provider }: { provider: Provider }) {
  const { t } = useLang();
  const { providerIds, setProviderKey, working, checkingLocal } = provider;
  const [open, setOpen] = useState("");
  const [query, setQuery] = useState("");
  const [draft, setDraft] = useState("");
  const [confirm, setConfirm] = useState("");
  const [problem, setProblem] = useState("");
  const [pending, setPending] = useState(false);
  const busy = working || checkingLocal || pending;
  const free = new Map(FREE_PROVIDERS.map(p => [p.id, p]));
  const change = async (id: string, key: string | null) => {
    setPending(true);
    setProblem("");
    const error = await setProviderKey(id, key);
    setPending(false);
    setConfirm("");
    if (error) return setProblem(error === "key" ? t("keyFormat") : t("keyStorage"));
    setOpen("");
    setDraft("");
    setQuery("");
  };
  const select = (id: string) => { setOpen(open === id ? "" : id); setDraft(""); setProblem(""); };
  const row = (info: ProviderInfo) => {
    const offer = free.get(info.id);
    const connected = providerIds.includes(info.id);
    const site = offer?.keys ?? info.docs;
    return <div className="set-row prov-row" key={info.id}>
      <div className="info">
        <div className="name">{info.name}
          {offer && <span className="free-tag">{t(offer.kind === "credit" ? "freeCredit" : offer.kind === "plan" ? "freePlan" : "freeModels")}</span>}
          {info.local && <span className="free-tag">{t("localServer")}</span>}
        </div>
        {offer && <div className="desc">{t(("free_" + info.id) as "free_openrouter")}{" "}
          <a href={offer.source} target="_blank" rel="noreferrer">{t("sourceLink")}</a></div>}
      </div>
      {confirm === info.id ? <>
        <button className="set-btn" onClick={() => setConfirm("")}>{t("cancel")}</button>
        <button className="set-btn danger" disabled={busy} onClick={() => void change(info.id, null)}>{t("disconnect")}</button>
      </> : connected ? <>
        <span className="key-state ready">{t("connected")}</span>
        <button className="set-btn" disabled={busy} onClick={() => select(info.id)}>{t("replaceKey")}</button>
        <button className="pv-icon" disabled={busy} title={t("disconnect")} aria-label={t("disconnect") + " " + info.name}
          onClick={() => setConfirm(info.id)}><Trash2 size={15} /></button>
      </> : <button className={"set-btn" + (offer ? " primary" : "")} disabled={busy} aria-expanded={open === info.id}
        onClick={() => info.local ? void change(info.id, "local") : select(info.id)}>{t("connect")}</button>}
      {open === info.id && <form className="prov-form" onSubmit={e => { e.preventDefault(); if (draft.trim()) void change(info.id, draft.trim()); }}>
        {site && <a className="set-btn" href={site} target="_blank" rel="noreferrer"><ExternalLink size={13} />{t(offer ? "getKey" : "openDocs")}</a>}
        <input autoFocus className="key-input" type="password" autoComplete="off" spellCheck={false} value={draft} disabled={busy}
          onChange={e => { setDraft(e.target.value); setProblem(""); }} placeholder={t("pasteKey")} aria-label={t("pasteKey")} />
        <button className="set-btn primary" disabled={busy || !draft.trim()}>{t("save")}</button>
        {problem && <p role="alert">{problem}</p>}
      </form>}
    </div>;
  };
  const others = providerIds.filter(id => !free.has(id));
  return <>
    <h4 className="prov-title">{t("freeProviders")}</h4>
    <p className="sub">{t("freeProvidersSub")}</p>
    {problem && !open && <p className="set-note" role="alert">{problem}</p>}
    <div className="set-group">{FREE_PROVIDERS.map(p => row(providerInfo(p.id)))}</div>
    {others.length > 0 && <><h4 className="prov-title">{t("yourProviders")}</h4><div className="set-group">{others.map(id => row(providerInfo(id)))}</div></>}
    <h4 className="prov-title">{t("allProviders")}</h4>
    <div className="set-group">
      <label className="pv-search"><Search size={15} />
        <input value={query} onChange={e => setQuery(e.target.value)} placeholder={t("findProvider")} /></label>
      {findProviders(query).map(row)}
      {query.trim() && !findProviders(query).length && <div className="set-row pv-muted">{t("noMatches")}</div>}
    </div>
    <p className="sub">{t("keysStored")}</p>
  </>;
}
