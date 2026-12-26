import { useState } from "react";
import { ExternalLink, Search, Trash2 } from "lucide-react";
import { useLang } from "../../app/i18n";
import type { Provider } from "../../app/useProvider";
import { FREE_PROVIDERS, PROVIDER_LIST, findProviders, otherProviders, providerInfo, type ProviderInfo } from "../../app/providerList";

// Connect any provider the bundled engine knows. The key goes to Windows Credential Manager.
export function ProviderKeys({ provider }: { provider: Provider }) {
  const { t } = useLang();
  const { providerIds, providerCounts, setProviderKey, working, checkingLocal } = provider;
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
    const error = await setProviderKey(id, key).catch(() => "storage");
    setPending(false);
    setConfirm("");
    if (error) return setProblem(t(error === "key" ? "keyFormat" : error === "busy" ? "keyBusy" : error === "provider" ? "keyProvider" : "keyStorage"));
    setOpen("");
    setDraft("");
    setQuery("");
  };
  const select = (id: string) => { setConfirm(""); setOpen(open === id ? "" : id); setDraft(""); setProblem(""); };
  const row = (info: ProviderInfo) => {
    const offer = free.get(info.id);
    const connected = providerIds.includes(info.id);
    const site = offer?.keys ?? info.docs;
    return <div className="set-row prov-row" key={info.id}>
      <div className="info">
        <div className="name">{info.name}
          {offer && <span className="free-tag">{t(info.id === "nvidia" ? "devAccess" : offer.kind === "credit" ? "freeCredit" : offer.kind === "plan" ? "freePlan" : "freeModels")}</span>}
          {info.local && <span className="free-tag">{t("localServer")}</span>}
        </div>
        {offer && <div className="desc">
          {info.id === "google" && t("googleNote") + " "}
          <a href={offer.source} target="_blank" rel="noreferrer">{t("sourceLink")}</a></div>}
      </div>
      {confirm === info.id ? <>
        <button className="set-btn" onClick={() => setConfirm("")}>{t("cancel")}</button>
        <button className="set-btn danger" disabled={busy} onClick={() => void change(info.id, null)}>{t("disconnect")}</button>
      </> : connected ? <>
        <span className="key-state ready">{t("connected")}{(providerCounts[info.id] ?? 0) > 1 && <span className="pv-count">{providerCounts[info.id]}</span>}</span>
        {!info.local && <button className="set-btn" aria-expanded={open === info.id} disabled={busy} onClick={() => select(info.id)}>{t("addKey")}</button>}
        <button className="pv-icon" disabled={busy} title={t("disconnect")} aria-label={t("disconnect") + " " + info.name}
          onClick={() => { select(""); setConfirm(info.id); }}><Trash2 size={15} /></button>
      </> : <button className={"set-btn" + (offer ? " primary" : "")} disabled={busy} aria-expanded={open === info.id}
        onClick={() => {
          if (info.local) { select(""); void change(info.id, "local"); }
          else select(info.id);
        }}>{t("connect")}</button>}
      {open === info.id && <form className="prov-form" data-unsaved={!!draft || undefined} onSubmit={e => { e.preventDefault(); if (!busy && draft.trim()) void change(info.id, draft.trim()); }}>
        {site && <a className="set-btn" href={site} target="_blank" rel="noreferrer"><ExternalLink size={13} />{t(offer ? "getKey" : "openDocs")}</a>}
        <input autoFocus className="key-input" type="password" autoComplete="off" spellCheck={false} value={draft} disabled={busy}
          onChange={e => { setDraft(e.target.value); setProblem(""); }} placeholder={t("pasteKey")} aria-label={t("pasteKey")} />
        <button className="set-btn primary" disabled={busy || !draft.trim()}>{t("save")}</button>
        {problem && <p role="alert">{problem}</p>}
      </form>}
    </div>;
  };
  const searching = !!query.trim();
  const results = searching ? findProviders(query) : [];
  const featured = FREE_PROVIDERS.filter(p => !providerIds.includes(p.id));
  const others = otherProviders([...providerIds, ...featured.map(p => p.id)]);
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
    {problem && !open && <p className="set-note" role="alert">{problem}</p>}
    {!searching && providerIds.length > 0 && <>
      <h4 className="prov-title">{t("yourProviders")}</h4>
      <div className="set-group">{providerIds.map(id => row(providerInfo(id)))}</div>
    </>}
    {!searching && featured.length > 0 && <>
      <h4 className="prov-title">{t("featuredProviders")}</h4>
      <div className="set-group">{featured.map(p => row(providerInfo(p.id)))}</div>
    </>}
    <p className="sub">{t("keysStored")}</p>
    {!searching && <>
      <h4 className="prov-title">{t("otherProviders")}<span className="pv-count">{others.length}</span></h4>
      <div className="set-group prov-all">{others.map(row)}</div>
    </>}
  </>;
}
