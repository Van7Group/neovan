import { scoreFor } from "../../app/ratings";
import { Activity } from "../ui/Activity";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { ArrowRight, Check, ChevronDown, RefreshCw, Search, Trash2 } from "lucide-react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { isTauri } from "../../app/updates";
import { useLang } from "../../app/i18n";
import { maskKey, type KeyRecord } from "../../app/keys";
import {
  effortName, effortOptions, PROVIDERS, providerName, type ProviderId, available, sourceName, type Connection, type ListedModel, type Rate,
} from "../../app/provider";
import { limitedModels } from "../../app/fallback";
import type { Provider } from "../../app/useProvider";
import { priceHint, priceLabel } from "../../app/prices";
import { ProviderIcon, ProviderKeys } from "./ProviderKeys";
import { providerInfo } from "../../app/providerList";
import { Confirm, FocusForm } from "../ui/Confirm";


type Props = { provider: Provider; onAdd: () => void };

function keyLabel(record: KeyRecord, index: number) {
  return providerName(record.provider) + " #" + (index + 1) + "  " + maskKey(record.secret);
}

function Scope({ provider, id, onChange, chat }: {
  provider: Provider; id: string; onChange: (id: string) => void; chat?: boolean;
}) {
  const { t } = useLang();
  return (
    <select className="set-select" aria-label={t(chat ? "keyScope" : "allKeys")} value={id}
      onChange={e => onChange(e.target.value)}>
      <option value="">{t(chat ? "autoKeys" : "allKeys")}</option>
      {provider.connections.map(({ record }, i) =>
        <option key={record.id} value={record.id}>{keyLabel(record, i)}</option>)}
    </select>
  );
}

function Refresh({ provider, id = "" }: { provider: Provider; id?: string }) {
  const { t } = useLang();
  const busy = provider.connections.some(c => (!id || id === c.record.id) && c.refreshing);
  const label = t(busy ? "checking" : id ? "refresh" : "refreshAll");
  return <button className="set-btn refresh" disabled={busy} aria-label={label} title={label}
    onClick={() => provider.store.refresh(id || undefined)}>
    <RefreshCw size={13} className={busy ? "spin" : ""} />{!id && label}
  </button>;
}

function useClock(enabled = true) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (!enabled) return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [enabled]);
  return now;
}

function useFormat() {
  const { t, lang } = useLang();
  const locale = lang;
  return {
    time: (ts: number) => new Date(ts).toLocaleString(locale, {
      month: "short", day: "numeric", hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false,
    }),
    number: (value?: number) => value === undefined ? t("unavailable") : value.toLocaleString(locale),
    problem: (status: number) => status === 0 ? t("networkProblem")
      : status === -1 ? t("badData") : "HTTP " + status,
  };
}

function KeyState({ c, now }: { c: Connection; now: number }) {
  const { t } = useLang();
  const { time, problem } = useFormat();
  const { record: k, catalogError, models } = c;
  const ok = models?.some(m => available(c, m, now));
  const label = k.disabled ? t("keyDisabled") + " (401)"
    : catalogError === 403 ? t("readDenied")
    : catalogError !== undefined ? t("checkFailed", { error: problem(catalogError) })
    : !models ? t("checking")
    : k.cooldownUntil > now ? t("pausedUntil", { time: time(k.cooldownUntil) })
    : !ok && models.some(m => m.route) ? t("unavailable")
    : ok ? t("keyReady") : t("noModels");
  return <span className={"key-state" + (ok && catalogError === undefined ? " ready" : "")}>{label}</span>;
}

export function KeysPage({ provider, onLimits, codex }: { provider: Provider; onLimits: () => void; codex?: ReactNode }) {
  const { t } = useLang();
  const { time } = useFormat();
  const [draft, setDraft] = useState("");
  const [duplicate, setDuplicate] = useState(false);
  const [confirm, setConfirm] = useState("");
  const { connections, store } = provider;
  // OpenCode itself is reached only through ACP; API keys are for other providers.
  const apis = PROVIDERS.filter(p => p.id !== "opencode");
  const [api, setApi] = useState<ProviderId>(apis[0].id);
  const [showKeys, setShowKeys] = useState(!isTauri() || (!provider.local && connections.length > 0));
  const now = useClock(showKeys && connections.length > 0);
  const [profiles, setProfiles] = useState<number[]>([]);
  const [target, setTarget] = useState(provider.profile);

  const [names, setNames] = useState<Record<number,string>>({});
  const [emails, setEmails] = useState<Record<number,string>>({});
  const [editing, setEditing] = useState<"new" | "rename" | null>(null);
  const [name, setName] = useState("");
  const [pending, setPending] = useState(false);
  const [notice, setNotice] = useState<"profileWait" | "profileDone" | "profileError" | "profileLoginError" | null>(null);
  const [signing, setSigning] = useState(false);
  const [loginInfo, setLoginInfo] = useState<{ code: string; url: string } | null>(null);
  const [codeCopied, setCodeCopied] = useState(false);
  const loginCancelled = useRef(false);
  const busy = provider.working || provider.checkingLocal || pending || signing;
  const active = provider.local && target === provider.profile;
  const profileName = (id: number) => !id ? t("localTemp")
    : emails[id] ?? (id === 1 ? t("localMain") : names[id] ?? t("profileNumber", { id }));
  useEffect(() => {
    if (!isTauri()) return;
    void invoke<number[]>("opencode_profiles").then(ids => {
      if (Array.isArray(ids)) setProfiles(prev => [...new Set([...ids, ...prev])]);
    }).catch(() => setNotice("profileError"));
    void invoke<Record<number,string>>("profile_names").then(labels => {
      if (labels) setNames(prev => ({...labels, ...prev}));
    }).catch(() => setNotice("profileError"));
    void invoke<Record<number,string>>("profile_emails").then(found => {
      if (found) setEmails(found);
    }).catch(() => setNotice("profileError"));
  }, []);
  useEffect(() => {
    if (profiles.length && !target && !provider.local) {
      setTarget(profiles.includes(provider.profile) ? provider.profile : profiles[0]);
    }
  }, [profiles, provider.profile, provider.local, target]);
  const loginTo = async (id: number) => {
    if (signing || provider.working || provider.checkingLocal) return;
    if (provider.local && provider.profile === id) return;
    loginCancelled.current = false;
    setSigning(true);
    setLoginInfo(null);
    setCodeCopied(false);
    setNotice("profileWait");
    let unlisten: (() => void) | undefined;
    try {
      unlisten = await listen<{ profile: number; code: string; url: string }>("profile-login", event => {
        const p = event.payload;
        if (p.profile !== id || (!p.code && !p.url)) return;
        if (p.code) setCodeCopied(false);
        setLoginInfo(prev => ({ code: p.code || prev?.code || "", url: p.url || prev?.url || "" }));
      });
    } catch { /* the code still arrives through the notice flow below */ }
    try {
      await invoke("login_profile", { profile: id });
      setNotice("profileDone");
      await provider.refreshProfiles(id);
      void invoke<Record<number,string>>("profile_emails").then(setEmails).catch(() => setNotice("profileError"));
      if (!(provider.local && provider.profile === id)) await provider.toggleLocal(id);
    } catch {
      if (!loginCancelled.current) setNotice("profileLoginError");
    } finally {
      unlisten?.();
      setSigning(false);
      setLoginInfo(null);
    }
  };
  const cancelLogin = async () => {
    loginCancelled.current = true;
    try { await invoke("cancel_login_profile"); } catch { /* already finished */ }
  };
  const copyCode = async () => {
    if (!loginInfo?.code && !loginInfo?.url) return;
    try {
      await navigator.clipboard.writeText(loginInfo.url || loginInfo.code);
      setCodeCopied(true);
    } catch { /* clipboard unavailable: the link stays visible */ }
  };
  const saveProfile = async () => {
    if (busy || !editing) return;
    if (editing === "rename" && !name.trim()) return;
    setPending(true);
    setNotice(null);
    try {
      let id = target;
      if (editing === "new") {
        const label = name.trim() || `OpenCode ${profiles.length + 1}`;
        id = await invoke<number>("create_profile", { name: label });
        setProfiles(prev => [...new Set([...prev, id])]);
        setTarget(id);
        if (name.trim()) setNames(prev => ({ ...prev, [id]: name.trim() }));
        setEditing(null);
        setPending(false);
        await loginTo(id);
        return;
      }
      await invoke("rename_profile", { profile: id, name: name.trim() });
      setNames(prev => ({ ...prev, [id]: name.trim() }));
      setEditing(null);
    } catch { setNotice("profileError"); }
    finally { setPending(false); }
  };
  return <>
    <h3>{t("providers")}</h3>
    {isTauri() && connections.length > 0 && <div className="source-switch">
      <button aria-pressed={!showKeys} onClick={() => { setDuplicate(false); setShowKeys(false); }}>OpenCode ACP</button>
      <button aria-pressed={showKeys} onClick={() => setShowKeys(true)}>{t("apiKeys")}{connections.length > 0 && <span className="pv-count">{connections.length}</span>}</button>
    </div>}
    {!showKeys && <>
    <h4 className="prov-title">OpenCode</h4>
    <section className="set-group profile-settings">
      <div className="set-row">
        <ProviderIcon info={providerInfo("opencode")} />
        <div className="info">
          <strong className="name">{t("localTitle")}</strong>
          {provider.local && <div className="key-state ready">{t("localActive", {profile: profileName(provider.profile)})}</div>}
        </div>
        <button className={active ? "set-btn" : "set-btn primary"} disabled={busy || !!editing} onClick={() => {setNotice(null); void provider.toggleLocal(target);}}>
          {t(provider.engineStage ?? (!provider.local ? "localStart" : target === provider.profile ? "localStop" : "localSwitch"))}
        </button>
      </div>
      <label className="set-row">
        <span className="info name">{t("localProfile")}</span>
        <select className="set-select" aria-label={t("localProfile")} value={target}
          disabled={busy || !!editing}
          onChange={event => { setNotice(null); setLoginInfo(null); setTarget(Number(event.target.value)); }}>
          {(profiles.length ? profiles : [provider.profile]).map(id =>
            <option key={id} value={id}>{profileName(id)}</option>)}
        </select>
      </label>
      <div className="set-row">
        {editing ? <FocusForm className="pv-line" data-unsaved={name !== (editing === "rename" ? names[target] ?? "" : "") || undefined} onSubmit={event => {event.preventDefault(); void saveProfile();}}>
          <input autoFocus className="key-input" aria-label={t("profileName")} placeholder={t("profileName")}
            autoComplete="off" value={name} maxLength={40} disabled={busy} onChange={e => setName(e.target.value)} />
          <button className="set-btn primary" disabled={busy || (editing === "rename" && !name.trim())}>{t(editing === "new" ? "add" : "rename")}</button>
          <button className="set-btn" type="button" disabled={busy} onClick={() => {setEditing(null);setNotice(null);}}>{t("cancel")}</button>
        </FocusForm> : <div className="pv-line">
          <button className="set-btn" disabled={busy} onClick={() => {setName("");setNotice(null);setEditing("new");}}>{t("profileCreate")}</button>
          {target >= 6 && <button className="set-btn" disabled={busy} onClick={() => {setName(names[target] ?? "");setNotice(null);setEditing("rename");}}>{t("rename")}</button>}
          {!active && target >= 1 && !emails[target] && <button className="set-btn" disabled={busy} onClick={() => void loginTo(target)}>{t("profileLogin")}</button>}
          {signing && <button className="set-btn" onClick={() => void cancelLogin()}>{t("cancel")}</button>}
          {active && <span className="pv-muted">{t("profileDisconnect")}</span>}
        </div>}
      </div>
      {notice && <div className="set-row" role="status">{t(notice)}</div>}
      {loginInfo && (loginInfo.code || loginInfo.url) && <>
        <div className="set-row profile-login">
          <span className="info name">{t("profileCode")}</span>
          {loginInfo.code && <code className="kbd profile-code">{loginInfo.code}</code>}
          {(loginInfo.code || loginInfo.url) && <button type="button" className="set-btn" onClick={() => void copyCode()}>{t(codeCopied ? "copied" : "copy")}</button>}
        </div>
        {loginInfo.url && <div className="profile-url-wrap"><code className="profile-url">{loginInfo.url}</code></div>}
      </>}
      {active && <LocalModels provider={provider} />}
    </section>
    {provider.localFailed && <p className="sub" role="alert">{t(provider.localFailed)}</p>}
    <p className="sub">{t("localHint")}</p>
    <button className="pv-link" onClick={onLimits}>{t("limits")} <ArrowRight size={14}/></button>
    {codex}
    {isTauri() && <ProviderKeys provider={provider} />}
    </>}
    {showKeys && <>
    {provider.local && <div className="pv-line api-notice"><span>{t("acpActive")}</span>
      <button className="set-btn" disabled={busy} onClick={()=>void provider.toggleLocal(provider.profile)}>{t("localStop")}</button></div>}
    <p className="sub">{t("providersSub")}</p>
    <form className="pv-line key-form" data-unsaved={!!draft || undefined} onSubmit={event => {
      event.preventDefault();
      if (!draft.trim()) return;
      if (store.add(draft.trim(), api)) {
        setDraft("");
        setDuplicate(false);
      } else setDuplicate(true);
    }}>
      <select className="set-select" value={api} aria-label={t("apiProvider")}
        onChange={e => {setDuplicate(false);setApi(e.target.value as ProviderId);}}>
        {apis.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
      </select>
      <input className="key-input" type="password" value={draft} spellCheck={false} autoComplete="off"
        onChange={e => { setDraft(e.target.value); setDuplicate(false); }}
        placeholder={t("newKeyFor", { provider: providerName(api) })} aria-label={t("newKey")} />
      <button className="set-btn primary" disabled={!draft.trim()}>{t("add")}</button>
    </form>
    {duplicate && <p className="set-note" role="alert">{t("keyDuplicate")}</p>}
    {connections.length > 0 && <>
      <div className="pv-line pv-toolbar">
        <button className="pv-link" onClick={onLimits}>{t("limits")} <ArrowRight size={14} /></button>
        <Refresh provider={provider} />
      </div>
      <div className="set-group">
        {connections.map((c, i) => <div className="set-row" key={c.record.id}>
          {confirm === c.record.id ? <>
            <div className="info name">{t("confirmRemove")}</div>
            <Confirm label={t("delete")} onCancel={() => setConfirm("")} onConfirm={() => { provider.remove(c.record.id); setConfirm(""); }} />
          </> : <>
            <div className="info">
              <div className="pv-line">{keyLabel(c.record, i)} <KeyState c={c} now={now} /></div>
              {Object.entries(c.record.modelPauses ?? {}).filter(([,pause]) => pause.until > now).map(([id,pause]) =>
                <div key={id} className="pv-muted">{pause.name}: {t(pause.estimated ? "localPause" : "retryTime", {time:time(pause.until)})}</div>)}
              <div className="pv-muted">
                {c.models ? t("modelsCount", { count: c.models.length }) + ", " : null}
                {c.checkedAt ? t("checked", { time: time(c.checkedAt) }) : t("keyAdded", { date: time(c.record.addedAt) })}
              </div>
            </div>
            <Refresh provider={provider} id={c.record.id} />
            <button className="pv-icon" onClick={() => setConfirm(c.record.id)} aria-label={t("delete") + " " + keyLabel(c.record, i)}><Trash2 size={15} /></button>
          </>}
        </div>)}
      </div>
    </>}
    </>}
  </>;
}

function LocalModels({ provider }: { provider: Provider }) {
  const { t } = useLang();
  return <label className="set-row">
    <span className="info name">{t("defaultModel")}<span className="pv-count">{provider.models.length}</span></span>
    <select className="set-select" aria-label={t("defaultModel")} value={provider.selected?.value ?? ""}
      onChange={e => provider.selectModel(e.target.value)}>
      {!provider.selected && <option disabled value="">{t("chooseModel")}</option>}
      {provider.models.map(m => <option key={m.value} value={m.value}>
        {m.name}{m.price ? " (" + priceLabel(m.price, t) + ")" : ""}
      </option>)}
    </select>
  </label>;
}

function RatingsSettings({ provider }: { provider: Provider }) {
  const { t, lang } = useLang();
  const { ratings } = provider;
  const [value, setValue] = useState("");
  const { snapshot, status, configured, limited } = ratings;
  const busy = status === "aaUpdating" || provider.working || configured === undefined;
  const date = (ms: number) => new Date(ms).toLocaleString(lang);
  return <section className="set-group aa-settings">
    <div className="set-row">
      <div className="info">
        <strong className="name">Artificial Analysis Intelligence Index{snapshot?.version === null ? "" : " v" + (snapshot?.version ?? 5.1)}</strong>
        <div className="desc">{snapshot ? t("aaDate", {date: date(snapshot.updated)}) : t("aaBaseline")}</div>
        <div className="desc">{t(configured ? "aaDaily" : "aaSetup")}</div>
        <div className="desc">https://artificialanalysis.ai/{configured ? "data-api" : "leaderboards/models"}</div>
      </div>
    </div>
    <div className="set-row">
      <button type="button" className="set-btn" disabled={busy || limited}
        onClick={()=>void ratings.refresh()}>{t("refresh")}</button>
      {configured && <button type="button" className="set-btn" disabled={busy}
        onClick={()=>{setValue(""); void ratings.remove();}}>{t("aaRemove")}</button>}
    </div>
    <details className="aa-advanced">
    <summary>{t("aaKey")}</summary>
    <form className="set-row" data-unsaved={!!value || undefined} onSubmit={async e => {
      e.preventDefault();
      if (!busy && !limited && value.trim()) {
        if (await ratings.refresh(value.trim() || undefined)) setValue("");
      }
    }}>
      <input type="password" className="key-input" autoComplete="off" spellCheck={false}
        aria-label={t("aaKey")} placeholder={t("aaKey")} value={value}
        onChange={e=>setValue(e.target.value)} disabled={busy}/>
      <button className="set-btn" disabled={busy || limited || !value.trim()}>{t("save")}</button>
    </form>
    </details>
    {status && <div className="set-row" role="status">{t(status, {date:date(ratings.blocked)})}</div>}
  </section>;
}

export function ModelsPage({ provider, onAdd, variant, onVariantChange }: Props & {
  variant: string; onVariantChange: (v: string) => void;
}) {
  const { t } = useLang();
  const [query, setQuery] = useState("");
  const { scoped, models, keyId, selected, selectModel } = provider;
  const [freeOnly, setFreeOnly] = useState(true);
  const variants = effortOptions(selected);
  const mixed = models.some(m => m.free === false) && models.some(m => m.free !== false);
  const visibleModels = models.filter(m => (!mixed || !freeOnly || m.free !== false) &&
    (m.name + " " + m.id).toLowerCase().includes(query.trim().toLowerCase()));
  if (provider.local) return <>
    <h3>{t("modelsPage")}</h3>
    <p className="sub">{t("localHint")}</p>
    <p className="sub">{t("priceNote")}</p>
    <RatingsSettings provider={provider} />
    <label className="pv-search"><Search size={15}/>
      <input value={query} onChange={e=>setQuery(e.target.value)} placeholder={t("searchModel")} aria-label={t("searchModel")}/>
    </label>
    {mixed && <div className="source-switch model-filter">
      <button aria-pressed={freeOnly} onClick={() => setFreeOnly(true)}>{t("onlyFree")}</button>
      <button aria-pressed={!freeOnly} onClick={() => setFreeOnly(false)}>{t("allModels")}</button>
    </div>}
    <div className="set-group local-list">{visibleModels
      .map(m => <button key={m.value} aria-pressed={m.value === selected?.value} onClick={()=>selectModel(m.value)}>
        <span>{m.name}<small>{m.id}</small></span>
        {m.price && (m.free ? <span className="free-tag" title={priceHint(m.price, t)}>{priceLabel(m.price, t)}</span>
          : <small className="model-price" title={priceHint(m.price, t)}>{priceLabel(m.price, t)}</small>)}
        <small>{scoreFor(m, provider.ratings.scores) ?? t("aaUnknown")}</small>{m.value === selected?.value && <Check size={16}/>}
      </button>)}</div>
    {!visibleModels.length && <p className="sub" role="status">{t(provider.checkingLocal ? "checking" : models.length ? "noMatches" : "noModels")}</p>}
  </>;
  const catalog = new Map<string, ListedModel>();
  for (const c of scoped) for (const m of c.models ?? []) catalog.set(m.value, m);
  const items = [...catalog.values()].filter(m =>
    [m.id, m.name, sourceName(m)].join(" ").toLowerCase().includes(query.trim().toLowerCase())
  ).sort((a, b) => Number(!!b.route) - Number(!!a.route) || a.name.localeCompare(b.name));
  return <>
    <h3>{t("modelsPage")}</h3>

    {isTauri() && <RatingsSettings provider={provider} />}
    {!provider.connections.length ? <button className="set-btn" onClick={onAdd}>{t("missingKey")}</button> : <>
      <div className="set-group pv-settings">
        <div className="set-row">
          <div className="info"><div className="name">{t("keyScope")}</div><div className="desc">{t("scopeHint")}</div></div>
          <Scope provider={provider} id={keyId} onChange={provider.setKeyId} chat />
        </div>
        <label className="set-row">
          <span className="info name">{t("defaultModel")}</span>
          <select className="set-select" value={selected?.value ?? ""} onChange={e => selectModel(e.target.value)}>
            <option value="" disabled>{t(models.length ? "chooseModel" : provider.loading ? "checking" : "noModels")}</option>
            {models.map(m => <option key={m.value} value={m.value} disabled={!m.ready}>{m.name} ({sourceName(m)}){!m.ready && ", " + t("unavailable")}</option>)}
          </select>
        </label>
        {variants.length > 1 && <div className="set-row effort-row">
          <span className="info name">{t("defaultVariant")}</span>
          <div className="effort-options" role="group" aria-label={t("defaultVariant")}>
            {variants.map(v => <button key={v} aria-pressed={v===variant} onClick={() => onVariantChange(v)}>{t(effortName(v))}</button>)}
          </div>
        </div>}
      </div>
      <div className="pv-line pv-toolbar">
        <strong>{t("catalog")} ({catalog.size})</strong>
        <Refresh provider={provider} id={keyId} />
      </div>

      <div className="set-group pv-catalog">
        <label className="pv-search"><Search size={15} />
          <input value={query} placeholder={t("searchModel")} aria-label={t("searchModel")} onChange={e => setQuery(e.target.value)} />
        </label>
        {!items.length && <div className="set-row pv-muted">{t(query ? "noMatches" : provider.loading ? "checking" : "noModels")}</div>}
        {items.map(m => {
          const ready = models.find(opt => opt.value === m.value)?.ready ?? 0;
          return <button className="pv-model" key={m.value} disabled={!ready}
            aria-pressed={m.value === selected?.value} onClick={() => selectModel(m.value)}>
            <span>{m.name}<small>{m.id !== m.name ? m.id + ", " : ""}{sourceName(m)}</small></span>
            <small>{m.route ? t("availableKeys", { count: ready }) : t("notForChat") + ", " + m.kind}</small>
            {m.value === selected?.value && <Check size={15} />}
          </button>;
        })}
      </div>
    </>}
  </>;
}

function UsageCharts({ rows }: { rows: Connection[] }) {
  const { t } = useLang();
  const { number } = useFormat();
  const sum = (field: "messages" | "requests" | "failures" | "limited" | "input" | "output" | "successes") => {
    const values = rows.map(c => c.record[field]).filter(x => x !== undefined);
    return values.length ? values.reduce((n, x) => n + x, 0) : 0;
  };
  const finished = sum("successes") + sum("failures");
  const metrics = [
    [t("sentMessages"), sum("messages")], [t("requests"), sum("requests")],
    [t("successes"), sum("successes")], [t("failed"), sum("failures")],
    [t("hits"), sum("limited")], [t("successRate"), finished ? Math.round(sum("successes") * 100 / finished) + "%" : t("unavailable")], [t("inputTokens"), sum("input")], [t("outputTokens"), sum("output")],
  ] as const;
  return <dl className="usage-grid">{metrics.map(([label, value]) =>
    <div key={label}><dt>{label}</dt><dd>{typeof value === "number" ? number(value) : value}</dd></div>
  )}</dl>;
}

function Remaining({ rate, label, now }: { rate?: Rate; label: string; now: number }) {
  const { t } = useLang();
  const { time, number } = useFormat();
  if (!rate || (rate.resetsAt && rate.resetsAt <= now)) return null;
  return <div className="pv-muted">{label}: {number(rate.remaining)}
    {rate.limit && " / " + number(rate.limit)}
    {rate.resetsAt && ", " + t("reset", { time: time(rate.resetsAt) })}</div>;
}

export function LimitsPage({ provider, onAdd, codex }: Props & { codex?: ReactNode }) {
  const { t, lang } = useLang();
  const [labels, setLabels] = useState<Record<number,string>>({});
  const [accounts, setAccounts] = useState<number[]>([]);
  const [labelsFailed, setLabelsFailed] = useState(false);
  useEffect(() => {
    if (!isTauri()) return;
    void Promise.all(["profile_names","profile_emails"].map(command =>
      invoke<Record<number,string>>(command).catch(() => { setLabelsFailed(true); return {}; })
    )).then(([names,emails])=>setLabels({...names,...emails}));
    void invoke<number[]>("opencode_profiles").then(ids => { if (Array.isArray(ids)) setAccounts(ids); })
      .catch(() => setLabelsFailed(true));
  }, []);
  const ids = [...new Set([...accounts, ...Object.keys(provider.usage).map(Number), ...(provider.local ? [provider.profile] : [])])];
  const largest = Math.max(1,...ids.map(i=>provider.usage[i]?.sent ?? 0));
  const { time, problem } = useFormat();
  const [id, setId] = useState("");
  const now = useClock();
  const rows = provider.connections.filter(c => !id || c.record.id === id);
  const ready = rows.filter(c => c.models?.some(m => available(c, m, now))).length;
  const limited = limitedModels(provider.limitsOf(), now);
  const accountName = (profile: number | null) => profile === null ? "" : labels[profile]
    || (profile >= 100 ? t("limitServer") : profile ? t("profileNumber", { id: profile }) : t("localTemp"));
  const clock = (until: number) => new Date(until).toLocaleString(lang, { hour: "2-digit", minute: "2-digit",
    ...(new Date(until).toDateString() !== new Date(now).toDateString() && { month: "short", day: "numeric" }) });
  return <>
    <h3>{t("limits")}</h3>
    {codex}
    {labelsFailed && <p className="sub">{t("profileError")}</p>}
    {limited.length > 0 && <>
      <h4 className="prov-title">{t("limitTitle")}</h4>
      <div className="set-group model-limits">{limited.map(({ model, routes, until }) => {
        const all = !!ids.length && ids.every(i => routes.some(r => r.profile === i));
        return <details key={model}>
          <summary><span><b>{provider.models.find(m => m.id === model)?.name ?? model}</b>
            <small>{t(all ? "limitAll" : "limitSome", { n: routes.length, of: Math.max(ids.length, routes.length) })}</small></span>
            <span>{t("limitBack", { time: clock(until) })}</span></summary>
          <ul>{routes.map(r => <li key={r.profile}><span>{accountName(r.profile)}</span><time>{clock(r.until)}</time></li>)}</ul>
        </details>;
      })}</div>
      <p className="sub">{t("limitHint")}</p>
    </>}
    {!!ids.length && <section className="set-group pv-overview">
      <Activity usage={provider.usage}/>
      <section className="account-bars">
        {ids.map(i => {
          const row = provider.usage[i];
          return <div key={i}><span title={labels[i]}><span>{labels[i] || (i ? t("profileNumber",{id:i}) : t("localTemp"))}</span>
            {provider.local && provider.profile === i && <Check size={13}/>}</span>
            <progress value={row?.sent ?? 0} max={largest}/>
            <b>{(row?.sent ?? 0).toLocaleString(lang)}</b><small>HTTP 429: {(row?.limited ?? 0).toLocaleString(lang)}</small></div>;
        })}
      </section>
    </section>}
    {!!rows.length && <p className="sub">{t("usageSub")}</p>}
    {!rows.length && !ids.length && !codex && <button className="set-btn" onClick={onAdd}>{t("missingKey")}</button>}
    {!!rows.length && <>
      <div className="pv-line pv-toolbar">
        <Scope provider={provider} id={id} onChange={setId} />
        <span className="pv-muted">{t("readyCount", { ready, count: rows.length })}</span>
      </div>
      <section className="set-group pv-overview">
        <strong>{t("usageSummary")}</strong>
        <UsageCharts rows={rows} />

      </section>
      <div className="set-group key-usage-list">{rows.map(c => {
        const k = c.record;
        return <section key={k.id} className="pv-usage">
          <div className="pv-line">
            <strong>{keyLabel(k, provider.connections.indexOf(c))}</strong>
            <KeyState c={c} now={now} />
          </div>
          {!!k.lastRequestAt && <div className="pv-muted">
            {t("lastCall")}, {time(k.lastRequestAt)}, {k.lastModel}, {problem(k.lastStatus ?? 0)}
          </div>}
          {Object.entries(k.modelPauses ?? {}).filter(([, p]) => p.until > now).map(([value, p]) =>
            <div key={value} className="pv-muted">{p.name}: {t(p.clientHint ? "clientLimit" : p.free ? "freeLimit" : "rateLimited")}{" "}
              {t(p.estimated ? "localPause" : "retryTime", { time: time(p.until) })}</div>)}
          <Remaining rate={k.requestRate} label={t("leftRequests")} now={now} />
          <Remaining rate={k.tokenRate} label={t("leftTokens")} now={now} />
          {rows.length > 1 && <details>
            <summary>{t("requests")}: {k.requests} <ChevronDown size={14} /></summary>
            <UsageCharts rows={[c]} />
          </details>}
        </section>;
      })}</div>
    </>}
  </>;
}
