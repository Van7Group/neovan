import { useCallback, useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { RefreshCw, Server } from "lucide-react";
import { useLang } from "../../app/i18n";
import { fullDisk, gigabytes, type Health, lowMemory, manyFiles, overloaded, problemCount } from "../../app/health";
import { serverProblem } from "../../app/remote";

const EVERY = 10 * 60_000;

// The state of the server next to the folder of its project.
export function ServerHealth({ host, onFix }: { host: string; onFix: (health: Health) => void }) {
  const { t, lang } = useLang();
  const [health, setHealth] = useState<Health>();
  const [at, setAt] = useState(0);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [open, setOpen] = useState(false);
  const alive = useRef(0), dialog = useRef<HTMLDialogElement>(null);
  const look = useCallback(async () => {
    const mine = ++alive.current;
    setBusy(true);
    try {
      const found = await invoke<Health>("remote_health", { host });
      if (mine !== alive.current) return;
      setHealth(found); setAt(Date.now()); setError("");
    } catch (e) {
      if (mine !== alive.current) return;
      const key = serverProblem(e);
      setError(key ? t(key) : String(e));
    } finally { if (mine === alive.current) setBusy(false); }
  }, [host, t]);
  const latest = useRef(look);
  latest.current = look;
  useEffect(() => {
    void latest.current();
    const timer = setInterval(() => { if (!document.hidden) void latest.current(); }, EVERY);
    return () => { alive.current++; clearInterval(timer); };
  }, [host]);
  useEffect(() => { if (open) dialog.current?.showModal(); }, [open]);

  const bad = health ? problemCount(health) : 0;
  const size = (bytes: number) => t("healthSize", { size: gigabytes(bytes).toLocaleString(lang, { maximumFractionDigits: gigabytes(bytes) < 10 ? 1 : 0 }) });
  const days = health ? Math.floor(health.uptime / 86400) : 0;
  return <>
    <button type="button" className={bad || error ? "set-btn health-btn bad" : "set-btn health-btn"} title={t("healthTitle", { host })} onClick={() => { setOpen(true); if (!busy && Date.now() - at > 60_000) void look(); }}>
      <Server size={13} />{error ? t("healthLost") : bad ? t("healthBad", { count: bad }) : t("server")}</button>
    {open && <dialog className="remove-project health-dialog" ref={dialog} aria-labelledby="health-title" onCancel={e => { e.preventDefault(); setOpen(false); }}>
      <header><h3 id="health-title">{t("healthTitle", { host })}</h3>
        <button type="button" className="tb-icon" disabled={busy} title={t("healthAgain")} aria-label={t("healthAgain")} onClick={() => void look()}><RefreshCw size={15} /></button></header>
      {error && <p role="alert">{error}{health && " " + t("healthOld")}</p>}
      {!health ? !error && <p role="status">{t("checking")}</p> : <>
        <p role="status">{busy ? t("checking") : t("healthAt", { time: new Date(at).toLocaleTimeString(lang, { hour: "2-digit", minute: "2-digit" }) })}</p>
        <section>
          {health.disks.map(disk => <div key={disk.path} className={fullDisk(disk) || manyFiles(disk) ? "health-row bad" : "health-row"}>
            <span>{t("healthDisk")} <code>{disk.path}</code></span><b>{t("healthFree", { free: size(disk.free), total: size(disk.total) })}</b>
            <progress max={100} value={disk.percent} aria-label={t("healthDisk") + " " + disk.path} />
            {manyFiles(disk) && <small>{t("healthFiles", { percent: disk.files })}</small>}
          </div>)}
          <div className={lowMemory(health) ? "health-row bad" : "health-row"}>
            <span>{t("healthMemory")}</span><b>{t("healthFree", { free: size(health.memory.free), total: size(health.memory.total) })}</b>
            <progress max={health.memory.total || 1} value={health.memory.total - health.memory.free} aria-label={t("healthMemory")} />
          </div>
          <div className={overloaded(health) ? "health-row bad" : "health-row"}>
            <span>{t("healthLoad")}</span><b>{t("healthCores", { load: health.load.toLocaleString(lang, { maximumFractionDigits: 1 }), cores: health.cores })}</b></div>
          <div className="health-row"><span>{t("healthUptime")}</span><b>{days ? t("healthDays", { count: days }) : t("healthToday")}</b></div>
        </section>
        <section>
          <h4>{t("healthServices")}</h4>
          {health.failed === null ? <p>{t("healthUnknown")}</p> : !health.failed.length ? <p>{t("healthNoFailed")}</p>
            : <ul>{health.failed.map(name => <li key={name}><code>{name}</code></li>)}</ul>}
          {!!health.containers?.length && <><h4>{t("healthContainers")}</h4>
            <ul>{health.containers.map(({ name, state }) => <li key={name}><code>{name}</code><small>{t(state === "unhealthy" ? "healthIll" : state === "restarting" ? "healthLoop" : "healthDead")}</small></li>)}</ul></>}
        </section>
        {health.restart && <p>{t("healthRestart")}</p>}
        {bad > 0 && !error && <p>{t("healthFixNote")}</p>}
      </>}
      <footer>
        <button type="button" className="set-btn" onClick={() => setOpen(false)}>{t("close")}</button>
        {bad > 0 && health && !error && <button type="button" className="set-btn primary" onClick={() => { setOpen(false); onFix(health); }}>{t("healthFix")}</button>}
      </footer>
    </dialog>}
  </>;
}
