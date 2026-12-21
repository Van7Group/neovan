import { useLang } from "../../app/i18n";
import { totalUsage, type ProfileUsage } from "../../app/profileUsage";

export function Breakdown({items}: {items: [string,number][]}) {
  const {lang} = useLang();
  const total = items.reduce((n,item) => n + item[1],0);
  return <section className="breakdown">
    <span className="distribution" aria-hidden="true">{items.map(([key,n]) =>
      <i key={key} style={{width: (total ? n / total * 100 : 0) + "%"}} />)}</span>
    <ul>{items.map(([label,n]) => <li key={label}><i/>{label}<b>{n.toLocaleString(lang)}</b></li>)}</ul>
  </section>;
}

export function Activity({usage}: {usage: Record<number,ProfileUsage>}) {
  const {t,lang} = useLang();
  const all = totalUsage(usage);
  return <section className="activity-chart">
    <header><strong>{t("allProfiles")}</strong><span>{t("sentMessages")}: {all.sent.toLocaleString(lang)}</span></header>
    <section className="chart-body">
      <section className="success-dial" style={{background: "conic-gradient(var(--info) " + (all.sent ? 100*all.completed/all.sent : 0) + "%, var(--border) 0)"}}>
        <span>{all.sent ? Math.round(100*all.completed/all.sent) + "%" : "0"}<small>{t("successRate")}</small></span>
      </section>
      <Breakdown items={[[t("successes"),all.completed], [t("stops"),all.stopped],
      [t("failed"),all.failed],["HTTP 429",all.limited]]}/>
    </section>
    <p className="pv-muted">{t("quotaUnknown")}</p>
  </section>;
}
