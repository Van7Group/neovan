import { useEffect, useState } from "react";
import { ArrowRight, Check, ChevronDown, RefreshCw, Search, Trash2 } from "lucide-react";
import { invoke } from "@tauri-apps/api/core";
import { isTauri } from "../../app/updates";
import { useLang } from "../../app/i18n";
import { maskKey, type KeyRecord } from "../../app/keys";
import {
  available, sourceName, type Connection, type ListedModel, type Rate,
} from "../../app/provider";
import type { Provider } from "../../app/useProvider";
import { variants } from "../../data/mock";

type Props = { provider: Provider; onAdd: () => void };

function keyLabel(record: KeyRecord, index: number) {
  return "#" + (index + 1) + "  " + maskKey(record.secret);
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
  const locale = lang === "ru" ? "ru-RU" : "en-US";
  return {
    time: (ts: number) => new Date(ts).toLocaleString(locale, {
      month: "short", day: "numeric", hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false,
    }),
    number: (value?: number) => value === undefined ? "—" : value.toLocaleString(locale),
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

export function KeysPage({ provider, onLimits }: { provider: Provider; onLimits: () => void }) {
  const { t, lang } = useLang();
  const ru = lang === "ru";
  const { time } = useFormat();
  const [draft, setDraft] = useState("");
  const [duplicate, setDuplicate] = useState(false);
  const [confirm, setConfirm] = useState("");
  const { connections, store } = provider;
  const [showKeys, setShowKeys] = useState(false);
  const now = useClock((!provider.local || showKeys) && connections.length > 0);
  const [profiles, setProfiles] = useState<number[]>([]);
  const [target, setTarget] = useState(provider.profile);
  const stats = provider.usage[target];
  const [names, setNames] = useState<Record<number,string>>({});
  const [editing, setEditing] = useState<"new" | "rename" | null>(null);
  const [name, setName] = useState("");
  const [pending, setPending] = useState(false);
  const [notice, setNotice] = useState<"profileWait" | "profileDone" | "profileError" | "profileLoginError" | null>(null);
  const busy = provider.working || provider.checkingLocal || pending;
  const active = provider.local && target === provider.profile;
  const profileName = (id: number) => !id ? t("localTemp") : id === 1 ? t("localMain")
    : "#" + id + (id <= 5 ? " · acc" + id : names[id] ? " · " + names[id] : "");
  useEffect(() => {
    if (!isTauri()) return;
    void invoke<number[]>("opencode_profiles").then(ids => {
      if (Array.isArray(ids)) setProfiles(prev => [...new Set([...ids, ...prev])]);
    }).catch(() => setNotice("profileError"));
    void invoke<Record<number,string>>("profile_names").then(labels => {
      if (labels) setNames(prev => ({...labels, ...prev}));
    }).catch(() => setNotice("profileError"));
  }, []);
  const saveProfile = async () => {
    if (busy || !editing || !name.trim()) return;
    setPending(true);
    setNotice(null);
    try {
      let id = target;
      if (editing === "new") {
        id = await invoke<number>("create_profile", { name: name.trim() });
        setProfiles(prev => [...new Set([...prev, id])]);
        setTarget(id);
      } else {
        await invoke("rename_profile", { profile: id, name: name.trim() });
      }
      setNames(prev => ({ ...prev, [id]: name.trim() }));
      setEditing(null);
    } catch { setNotice("profileError"); }
    finally { setPending(false); }
  };
  const login = async () => {
    if (busy || active || target < 6) return;
    setPending(true);
    setNotice("profileWait");
    try {
      await invoke("login_profile", { profile: target });
      setNotice("profileDone");
    } catch { setNotice("profileLoginError"); }
    finally { setPending(false); }
  };
  return <>
    <h3>{t("providers")}</h3>
    {isTauri() && <section className="set-group profile-settings">
      <div className="set-row">
        <div className="info">
          <div className="pv-line"><strong>{t("localTitle")} · ACP</strong>
            {provider.local && <span className="key-state ready">{t("localActive", {profile: profileName(provider.profile)})}</span>}
          </div>
          <div className="pv-muted">{ru ? "Один встроенный OpenCode для всех профилей. Для другого аккаунта создайте профиль и войдите в него." : "One bundled OpenCode for all profiles. To add an account, create a profile and sign in."}</div>
        </div>
      </div>
      <label className="set-row">
        <span className="info name">{t("localProfile")}</span>
        <select className="set-select" aria-label={t("localProfile")} value={target}
          disabled={busy || !!editing}
          onChange={event => { setNotice(null); setTarget(Number(event.target.value)); }}>
          {[...new Set([0, ...profiles, provider.profile])].map(id =>
            <option key={id} value={id}>{profileName(id)}</option>)}
        </select>
      </label>
      <div className="set-row">
        {editing ? <form className="pv-line" onSubmit={event => {event.preventDefault(); void saveProfile();}}>
          <input autoFocus className="key-input" aria-label={t("profileName")} placeholder={t("profileName")}
            autoComplete="off" value={name} maxLength={40} disabled={busy} onChange={e => setName(e.target.value)} />
          <button className="set-btn primary" disabled={busy || !name.trim()}>{t(editing === "new" ? "add" : "rename")}</button>
          <button className="set-btn" type="button" disabled={busy} onClick={() => {setEditing(null);setNotice(null);}}>{t("cancel")}</button>
        </form> : <div className="pv-line">
          <button className="set-btn" disabled={busy} onClick={() => {setName("");setNotice(null);setEditing("new");}}>{t("profileCreate")}</button>
          {target >= 6 && <>
            <button className="set-btn" disabled={busy} onClick={() => {setName(names[target] ?? "");setNotice(null);setEditing("rename");}}>{t("rename")}</button>
            <button className="set-btn" disabled={busy || active} onClick={login}>{t("profileLogin")}</button>
            {active && <span className="pv-muted">{t("profileDisconnect")}</span>}
          </>}
        </div>}
      </div>
      {notice && <div className="set-row" role="status">{t(notice)}</div>}
      <div className="set-row">
        <div className="info">
          {target >= 6 && !active && <div className="name">{ru ? "После входа подключите выбранный профиль." : "After sign-in, connect the selected profile."}</div>}
          <div className="pv-muted">{t("localHint")}</div>
          {provider.localFailed && <p role="alert">{t("localFailed")}</p>}
        </div>
        <button className="set-btn" disabled={busy || !!editing} onClick={() => {setNotice(null); void provider.toggleLocal(target);}}>
          {t(provider.checkingLocal ? "checking" : !provider.local ? "localStart" : target === provider.profile ? "localStop" : "localSwitch")}
        </button>
      </div>
      {active && <LocalModels provider={provider} />}
      <div className="set-row">
        <div className="info">
          <div className="name">{ru ? "Статистика профиля с запуска NeoVan" : "Profile activity since launch"}</div>
          <div className="pv-line profile-counts">
            <span>{ru ? "Сообщения" : "Messages"} <b>{stats?.sent ?? 0}</b></span>
            <span>{ru ? "Готово" : "Completed"} <b>{stats?.completed ?? 0}</b></span>
            <span>{ru ? "Остановлено" : "Stopped"} <b>{stats?.stopped ?? 0}</b></span>
            <span>{ru ? "Ошибки" : "Errors"} <b>{stats?.failed ?? 0}</b></span>
            <span>HTTP 429 <b>{stats?.limited ?? 0}</b></span>
          </div>
          {stats && <div className="pv-muted">{stats.model} · {time(stats.at)}{stats.last === "limited" && " · HTTP 429"}</div>}
          <div className="pv-muted">{ru ? "Серверная квота неизвестна. Счётчики показывают только активность в NeoVan." : "Server quota is unknown. Counts reflect activity in NeoVan only."}</div>
        </div>
      </div>
    </section>}
    {provider.local && <button className="pv-line api-toggle" aria-expanded={showKeys} onClick={() => setShowKeys(!showKeys)}>
      <ChevronDown size={15}/>{ru ? "Ключи API" : "API keys"} · {connections.length}
      <span className="pv-muted">{ru ? "Не используются в ACP" : "Unused in ACP"}</span>
    </button>}
    {(!provider.local || showKeys) && <>
    {!provider.local && <div className="pv-line"><strong>{ru ? "Ключи API" : "API keys"}</strong></div>}
    <p className="sub">{t("providersSub")}</p>
    <form className="pv-line key-form" onSubmit={event => {
      event.preventDefault();
      if (!draft.trim()) return;
      if (store.add(draft.trim())) {
        setDraft("");
        setDuplicate(false);
      } else setDuplicate(true);
    }}>
      <strong>opencode.ai</strong>
      <input className="key-input" type="password" value={draft} spellCheck={false} autoComplete="off"
        onChange={e => { setDraft(e.target.value); setDuplicate(false); }}
        placeholder={t("newKey")} aria-label={t("newKey")} />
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
            <button className="set-btn" onClick={() => setConfirm("")}>{t("cancel")}</button>
            <button className="set-btn" onClick={() => { provider.remove(c.record.id); setConfirm(""); }}>{t("delete")}</button>
          </> : <>
            <div className="info">
              <div className="pv-line">{keyLabel(c.record, i)} <KeyState c={c} now={now} /></div>
              {Object.entries(c.record.modelPauses ?? {}).filter(([,pause]) => pause.until > now).map(([id,pause]) =>
                <div key={id} className="pv-muted">{pause.name} · {t(pause.estimated ? "localPause" : "retryTime", {time:time(pause.until)})}</div>)}
              <div className="pv-muted">
                {c.models ? t("modelsCount", { count: c.models.length }) + ", " : null}
                {c.checkedAt ? t("checked", { time: time(c.checkedAt) }) : t("keyAdded", { date: time(c.record.addedAt) })}
              </div>
            </div>
            <Refresh provider={provider} id={c.record.id} />
            <button className="pv-icon" onClick={() => setConfirm(c.record.id)} aria-label={t("delete")}><Trash2 size={15} /></button>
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
    <span className="info name">{t("defaultModel")} · {provider.models.length}</span>
    <select className="set-select" aria-label={t("defaultModel")} value={provider.selected?.value ?? ""}
      onChange={e => provider.selectModel(e.target.value)}>
      {provider.models.map(m => <option key={m.value} value={m.value}>{m.name}</option>)}
    </select>
  </label>;
}

export function ModelsPage({ provider, onAdd, variant, onVariantChange }: Props & {
  variant: string; onVariantChange: (v: string) => void;
}) {
  const { t } = useLang();
  const [query, setQuery] = useState("");
  const { scoped, models, keyId, selected, selectModel } = provider;
  if (provider.local) return <>
    <h3>{t("modelsPage")}</h3>
    <p className="sub">{t("localHint")}</p>
    <LocalModels provider={provider} />
  </>;
  const catalog = new Map<string, ListedModel>();
  for (const c of scoped) for (const m of c.models ?? []) catalog.set(m.value, m);
  const items = [...catalog.values()].filter(m =>
    [m.id, m.name, sourceName(m)].join(" ").toLowerCase().includes(query.trim().toLowerCase())
  ).sort((a, b) => Number(!!b.route) - Number(!!a.route) || a.name.localeCompare(b.name));
  return <>
    <h3>{t("modelsPage")}</h3>
    <p className="sub">{t("modelsSub")}</p>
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
        <label className="set-row">
          <span className="info name">{t("defaultVariant")}</span>
          <select className="set-select" value={variant} onChange={e => onVariantChange(e.target.value)}>
            {variants.map(v => <option key={v}>{v}</option>)}
          </select>
        </label>
      </div>
      <div className="pv-line pv-toolbar">
        <strong>{t("catalog")} ({catalog.size})</strong>
        <Refresh provider={provider} id={keyId} />
      </div>
      <p className="pv-muted">{t("catalogHint")}</p>
      <div className="set-group pv-catalog">
        <label className="pv-search"><Search size={15} />
          <input value={query} placeholder={t("searchModel")} onChange={e => setQuery(e.target.value)} />
        </label>
        {!items.length && <div className="set-row pv-muted">{t(query ? "noMatches" : provider.loading ? "checking" : "noModels")}</div>}
        {items.map(m => {
          const ready = models.find(opt => opt.value === m.value)?.ready ?? 0;
          return <button className="pv-model" key={m.value} disabled={!ready}
            aria-pressed={m.value === selected?.value} onClick={() => selectModel(m.value)}>
            <span>{m.name}<small>{m.id} ({sourceName(m)})</small></span>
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
  const requests = sum("requests");
  const successes = sum("successes");
  const failures = sum("failures");
  const limited = sum("limited");
  const input = sum("input");
  const output = sum("output");
  const finished = successes + failures;
  const rate = finished > 0 ? successes / finished : 0;
  const ratio = (value: number, of: number) => (of > 0 ? Math.round((value / of) * 100) : 0);
  const tokensMax = Math.max(input, output, 1);
  const circumference = 2 * Math.PI * 34;
  const bar = (label: string, value: number, width: number, fill: string) => (
    <div className="pv-bar-row" key={label}>
      <span>{label}</span>
      <span className="pv-track"><span className={`pv-fill ${fill}`} style={{ width: `${width}%` }} /></span>
      <b>{number(value)}</b>
    </div>
  );
  return <div className="pv-charts">
    <div className="pv-donut" role="img" aria-label={`${t("successRate")}: ${ratio(successes, finished)}%`}>
      <svg width="96" height="96" viewBox="0 0 96 96" aria-hidden="true">
        <circle cx="48" cy="48" r="34" fill="none" stroke="var(--border2)" strokeWidth="10" />
        <circle cx="48" cy="48" r="34" fill="none" stroke="#77c59c" strokeWidth="10" strokeLinecap="round"
          strokeDasharray={circumference} strokeDashoffset={circumference * (1 - rate)}
          transform="rotate(-90 48 48)" />
      </svg>
      <span className="pv-donut-num">{ratio(successes, finished)}%</span>
      <span className="pv-donut-label">{t("successRate")}</span>
    </div>
    <div className="pv-bars">
      {bar(t("sentMessages"), sum("messages"), ratio(sum("messages"), requests), "in")}
      <div className="pv-bar-row">
        <span>{t("requests")}</span>
        <span className="pv-track">
          <span className="pv-fill ok" style={{ width: `${ratio(successes, requests)}%` }} />
          <span className="pv-fill bad" style={{ width: `${ratio(failures, requests)}%` }} />
        </span>
        <b>{number(requests)}</b>
      </div>
      {bar(t("successes"), successes, ratio(successes, finished), "ok")}
      {bar(t("failed"), failures, ratio(failures, finished), "bad")}
      {bar(t("hits"), limited, ratio(limited, requests), "warn")}
      {bar(t("inputTokens"), input, Math.round((input / tokensMax) * 100), "in")}
      {bar(t("outputTokens"), output, Math.round((output / tokensMax) * 100), "out")}
    </div>
  </div>;
}

function Remaining({ rate, label, now }: { rate?: Rate; label: string; now: number }) {
  const { t } = useLang();
  const { time, number } = useFormat();
  if (!rate || (rate.resetsAt && rate.resetsAt <= now)) return null;
  return <div className="pv-muted">{label}: {number(rate.remaining)}
    {rate.limit && " / " + number(rate.limit)}
    {rate.resetsAt && ", " + t("reset", { time: time(rate.resetsAt) })}</div>;
}

export function LimitsPage({ provider, onAdd }: Props) {
  const { t } = useLang();
  const { time, problem } = useFormat();
  const [id, setId] = useState("");
  const now = useClock();
  const rows = provider.connections.filter(c => !id || c.record.id === id);
  const ready = rows.filter(c => c.models?.some(m => available(c, m, now))).length;
  return <>
    <h3>{t("limits")}</h3>
    <p className="sub">{t("usageSub")}</p>
    {!rows.length ? <button className="set-btn" onClick={onAdd}>{t("missingKey")}</button> : <>
      <div className="pv-line pv-toolbar">
        <Scope provider={provider} id={id} onChange={setId} />
        <span className="pv-muted">{t("readyCount", { ready, count: rows.length })}</span>
      </div>
      <section className="set-group pv-overview">
        <strong>{t("usageSummary")}</strong>
        <UsageCharts rows={rows} />
        <p className="pv-muted">{t("usageHint")}</p>
      </section>
      {rows.map(c => {
        const k = c.record;
        return <section key={k.id} className="set-group pv-usage">
          <div className="pv-line">
            <strong>{keyLabel(k, provider.connections.indexOf(c))}</strong>
            <KeyState c={c} now={now} />
          </div>
          {!!k.lastRequestAt && <div className="pv-muted">
            {t("lastCall")}, {time(k.lastRequestAt)}, {k.lastModel}, {problem(k.lastStatus ?? 0)}
          </div>}
          {Object.entries(k.modelPauses ?? {}).filter(([, p]) => p.until > now).map(([value, p]) =>
            <div key={value} className="pv-muted">{p.name} · {t(p.clientHint ? "clientLimit" : p.free ? "freeLimit" : "rateLimited")}{" "}
              {t(p.estimated ? "localPause" : "retryTime", { time: time(p.until) })}</div>)}
          <Remaining rate={k.requestRate} label={t("leftRequests")} now={now} />
          <Remaining rate={k.tokenRate} label={t("leftTokens")} now={now} />
          {rows.length > 1 && <details>
            <summary>{t("requests")}: {k.requests} <ChevronDown size={14} /></summary>
            <UsageCharts rows={[c]} />
          </details>}
        </section>;
      })}
    </>}
  </>;
}
