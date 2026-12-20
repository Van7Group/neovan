import { useEffect, useState } from "react";
import { ArrowRight, Check, ChevronDown, RefreshCw, Search, Trash2 } from "lucide-react";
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

function useClock() {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  return now;
}

function useFormat() {
  const { t, lang } = useLang();
  const locale = lang === "ru" ? "ru-RU" : "en-US";
  return {
    time: (ts: number) => new Date(ts).toLocaleString(locale, {
      month: "short", day: "numeric", hour: "2-digit", minute: "2-digit", hour12: false,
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
    : ok ? t("keyReady") : t("noModels");
  return <span className={"key-state" + (ok && catalogError === undefined ? " ready" : "")}>{label}</span>;
}

export function KeysPage({ provider, onLimits }: { provider: Provider; onLimits: () => void }) {
  const { t } = useLang();
  const { time } = useFormat();
  const now = useClock();
  const [draft, setDraft] = useState("");
  const [duplicate, setDuplicate] = useState(false);
  const [confirm, setConfirm] = useState("");
  const { connections, store } = provider;
  return <>
    <h3>{t("providers")}</h3>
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
  </>;
}

export function ModelsPage({ provider, onAdd, variant, onVariantChange }: Props & {
  variant: string; onVariantChange: (v: string) => void;
}) {
  const { t } = useLang();
  const [query, setQuery] = useState("");
  const { scoped, models, keyId, selected, selectModel } = provider;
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
  const sum = (field: "requests" | "failures" | "limited" | "input" | "output" | "successes") => {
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
