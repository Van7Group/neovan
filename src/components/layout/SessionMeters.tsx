import { useState, useEffect, useRef } from "react";
import { Gauge, ArrowRight } from "lucide-react";
import type { Provider } from "../../app/useProvider";
import { useLang } from "../../app/i18n";
import type { Rate } from "../../app/provider";
import { limitedModels, limitSummary } from "../../app/fallback";
import { Activity, Breakdown } from "../ui/Activity";
import { TokenRing } from "../ui/controls";

export interface MeterProps {
  provider: Provider;
  userTokens: number;
  tokens: number;
  modelName?: string;
  messages: number;
  onLimits: () => void;
}
function fresh(rate: Rate | undefined, now: number) {
  return rate && (!rate.resetsAt || rate.resetsAt > now) ? rate : undefined;
}

export function SessionMeters({ provider, userTokens, tokens, messages, modelName, onLimits }: MeterProps) {
  const { t, lang } = useLang();
  const fmt = (v: number) => v.toLocaleString(lang);
  const [menu, setMenu] = useState<"context" | "limits" | null>(null);
  const box = useRef<HTMLDivElement>(null);
  const [clock, tick] = useState(0);
  const now = Date.now();
  const {selected, local, scoped, profile, usage} = provider;
  const max = modelName && modelName !== selected?.name ? undefined : selected?.context;
  const matching = local ? [] : scoped.filter(c => c.models?.some(m => m.value === selected?.value));
  const record = matching.length === 1 && matching[0].record.lastModel === selected?.name ? matching[0].record : undefined;
  const requests = fresh(record?.requestRate, now);
  const tokensLeft = fresh(record?.tokenRate, now);
  const localLimits = limitSummary(provider.limitsOf(), now);
  const nextReset = Math.min(requests?.resetsAt ?? Infinity, tokensLeft?.resetsAt ?? Infinity, localLimits.next?.until ?? Infinity);
  useEffect(() => {
    if (!Number.isFinite(nextReset)) return;
    const timer = setTimeout(() => tick(n => n+1), Math.min(2147483647, Math.max(0,nextReset - Date.now()) + 10));
    return () => clearTimeout(timer);
  }, [nextReset,clock]);
  const toButton = () => box.current?.querySelector<HTMLButtonElement>('[aria-expanded="true"]')?.focus();
  useEffect(() => {
    if (!menu) return;
    box.current?.querySelector<HTMLElement>(".meter-pop")?.focus();
    const outside = (e: Event) => { if (!box.current?.contains(e.target as Node)) setMenu(null); };
    const escape = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !e.isComposing && !e.defaultPrevented) {
        e.stopPropagation();
        toButton();
        setMenu(null);
      }
    };
    document.addEventListener("pointerdown", outside);
    document.addEventListener("focusin", outside);
    document.addEventListener("keydown", escape);
    return () => {
      document.removeEventListener("pointerdown", outside);
      document.removeEventListener("focusin", outside);
      document.removeEventListener("keydown", escape);
    };
  }, [menu]);
  const context = t("context");
  const limit = t("limits");
  const ratios = [requests,tokensLeft].flatMap(r => r?.limit ? [r.remaining / r.limit] : []);
  const ratio = ratios.length ? Math.max(0, Math.min(1,...ratios)) : undefined;
  const rateText = (r: Rate) => fmt(r.remaining) + (r.limit ? " / " + fmt(r.limit) : "");
  const stats = usage[profile];
  return <div className="session-meters" ref={box}>
    <button className="meter-btn" title={context} aria-label={context} aria-haspopup="dialog" aria-expanded={menu==="context"}
      onClick={() => setMenu(menu==="context" ? null : "context")}>
      <TokenRing label={tokens < 1000 ? String(tokens) : (tokens / 1000).toFixed(1) + "k"} ratio={max ? tokens/max : 0} />
    </button>
    <button className="meter-btn" title={limit} aria-label={limit} aria-haspopup="dialog" aria-expanded={menu==="limits"}
      onClick={() => setMenu(menu==="limits" ? null : "limits")}>
      {ratio === undefined ? <Gauge size={18}/> : <TokenRing label={Math.round(ratio*100)+"%"} ratio={ratio}/>}
    </button>
    {menu && <section className="meter-pop" role="dialog" tabIndex={-1} aria-label={menu==="context"?context:limit}>
      <strong>{menu==="context"?context:limit}</strong>
      {menu === "context" && modelName ? <p>{modelName}</p> : selected && <p>{selected.name} ({local ? "ACP" : "API"})</p>}
      {menu==="context" ? <>
        <section className="metric-total"><strong>{fmt(tokens)}</strong> {t("estimatedTokens")}</section>
        {max && <><progress max={max} value={tokens}/><p>{t("windowSize")} {fmt(max)}</p></>}
        <Breakdown items={[[t("you"),userTokens],[t("assistant"),tokens-userTokens]]}/>
        <div>{t("sentMessages")}<b>{fmt(messages)}</b></div>
        <p>{t("estimateNote")}</p>
      </> : <>
        {requests && <div>{t("leftRequests")}<b>{rateText(requests)}</b></div>}
        {tokensLeft && <div>{t("leftTokens")}<b>{rateText(tokensLeft)}</b></div>}
        {ratio !== undefined && <p>{t("ringNote")}</p>}
        {local && <Activity usage={usage}/>}
        {local && <div>{profile ? t("profileNumber",{id:profile}) : t("localTemp")}<b>{fmt(stats?.sent ?? 0)}</b></div>}
        {local && localLimits.paused > 0 && <div>{t("limitCount",{count:limitedModels(provider.limitsOf(), now).length})}
          {localLimits.next && <b>{new Date(localLimits.next.until).toLocaleTimeString(lang,{hour:"2-digit",minute:"2-digit"})}</b>}</div>}

        {selected?.pause && <p>{t(selected.pause.estimated ? "localPause":"retryTime",{time:new Date(selected.pause.until).toLocaleString(lang)})}</p>}
        {!local && !requests && !tokensLeft && <p>{t(matching.length>1 ? "multiKeys" : "quotaUnavailable")}</p>}
        <button onClick={() => { toButton(); setMenu(null); onLimits(); }}>{t("settings")} <ArrowRight size={14}/></button>
      </>}
    </section>}
  </div>;
}
