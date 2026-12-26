import { useEffect } from "react";
import { Check, RefreshCw } from "lucide-react";
import { codexProfileWords, type CodexWindow, type useCodex } from "../../app/codex";
import { percentLeft, periodName, planName } from "../../app/codexAccounts";
import { useLang } from "../../app/i18n";
import { providerInfo } from "../../app/providerList";
import { ProviderIcon } from "./ProviderKeys";

export function CodexLimits({ codex }: { codex: ReturnType<typeof useCodex> }) {
  const { t, lang } = useLang();
  const w = codexProfileWords(lang);
  const { refreshAccounts } = codex;
  useEffect(() => { void refreshAccounts(); }, []);
  const limit = (value: CodexWindow, other: string) => {
    const left = percentLeft(value.usedPercent), period = periodName(value.windowDurationMins, lang);
    const name = period ? t("codexPeriod", { period }) : other;
    return <div className="codex-window">
      <span>{name}</span><b>{t("codexLeft", { n: left })}</b>
      <progress className={left === 0 ? "none" : left <= 20 ? "low" : ""} value={left} max={100} aria-label={name} />
      {!!value.resetsAt && <small>{t("codexResets", { time: new Date(value.resetsAt * 1000)
        .toLocaleString(lang, { day: "numeric", month: "long", hour: "2-digit", minute: "2-digit" }) })}</small>}
    </div>;
  };
  return <section className="set-group codex-limits">
    <header>
      <ProviderIcon info={providerInfo("openai")} /><strong>Codex</strong>
      <button type="button" className="set-btn refresh" disabled={codex.checking} onClick={() => void refreshAccounts(true)}>
        <RefreshCw size={13} className={codex.checking ? "spin" : ""} />{t(codex.checking ? "checking" : "refresh")}</button>
    </header>
    {codex.profiles.map(({ id, name }) => {
      const account = codex.accounts[id], title = codex.titles[id] ?? name, plan = planName(account?.plan);
      return <article key={id}>
        <div className="codex-who">
          <strong title={title}>{title}</strong>
          {codex.engine === "codex" && id === codex.profile && <Check size={14} aria-label={t("codexUsed")} />}
          {title !== name && !title.endsWith(`(${name})`) && <small>{name}</small>}
          {plan && <span className="kbd">{plan}</span>}
        </div>
        {!account ? <small>{codex.checking ? t("codexChecking") : w.accountFailed}</small>
          : !account.signedIn ? <small>{w.signedOut}</small>
          : account.primary || account.secondary ? <>
            {account.primary && limit(account.primary, w.primary)}
            {account.secondary && limit(account.secondary, w.secondary)}
          </> : <small>{t("codexNoLimits")}</small>}
      </article>;
    })}
  </section>;
}
