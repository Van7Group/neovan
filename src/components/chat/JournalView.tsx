import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { ListTree } from "lucide-react";
import { useLang } from "../../app/i18n";
import { type Journal, type LineKind, rows, totals } from "../../app/journal";
import { loadJournal } from "../../app/journalStore";
import { formatElapsed } from "./elapsed";

const LABEL = {
  model: "journalModel", engine: "journalEngine", you: "journalYou", route: "journalRoute", cut: "journalCut",
  read: "stepRead", search: "stepSearch", edit: "stepEdit", run: "stepRun", fetch: "stepFetch", web: "stepWeb", use: "stepUse",
  busy: "stepBusy", limit: "stepLimit", check: "stepVerify", away: "stepAway",
  ok: "journalOk", stopped: "journalStopped", limited: "journalLimited", stalled: "journalStalled", failed: "journalFailed",
} as const satisfies Record<LineKind, string>;

export function JournalView({ id, live }: { id: string; live: boolean }) {
  const { t } = useLang();
  const [open, setOpen] = useState(false);
  const [journal, setJournal] = useState<Journal | null>();
  useEffect(() => {
    if (!open) return;
    let active = true;
    const look = () => void loadJournal(id).then(found => { if (active) setJournal(found ?? null); }, () => { if (active) setJournal(null); });
    look();
    const timer = live ? setInterval(look, 1000) : undefined;
    return () => { active = false; clearInterval(timer); };
  }, [id, open, live]);
  // While the agent works the newest line stays in view, unless the reader scrolled up.
  const list = useRef<HTMLOListElement>(null), left = useRef<number | undefined>(undefined);
  if (live && open) left.current ??= 0;
  useLayoutEffect(() => {
    const el = list.current;
    if (!el) { left.current = open && live ? 0 : undefined; return; }
    if (left.current === undefined || el.scrollTop < left.current - 40) return;
    el.scrollTop = el.scrollHeight;
    left.current = el.scrollTop;
  }, [journal, live, open]);
  const time = (ms: number) => formatElapsed(Math.round(ms / 1000));
  // A reply cut off by closing the app has no ending: count only up to the last line.
  const now = journal ? live ? Date.now() : journal.startedAt + journal.lines[journal.lines.length - 1].at : 0;
  const sum = journal && totals(journal, now);
  return <>
    <button type="button" className="reply-copy" aria-expanded={open} onClick={() => setOpen(!open)}><ListTree size={13} />{t("journal")}</button>
    {open && <section className="journal" aria-label={t("journal")}>
      {!journal || !sum ? <p role="status">{t(journal === null ? "journalNone" : "checking")}</p> : <>
        <p>{[t("journalAll", { time: time(sum.all) }), t("journalWaitModel", { time: time(sum.model) }),
          sum.you > 0 && t("journalWaitYou", { time: time(sum.you) }), sum.limit > 0 && t("journalWaitLimit", { time: time(sum.limit) })].filter(Boolean).join(", ")}</p>
        <ol ref={list}>{rows(journal, now).filter(row => row.kind !== "model" || row.took >= 1000).map((row, i) => <li key={i} className={row.took >= 60_000 ? "long" : undefined}>
          <time>{time(row.at)}</time><span>{t(LABEL[row.kind])}{row.text && <code title={row.text}>{row.text}</code>}</span>
          {row.took >= 1000 && <b>{time(row.took)}</b>}
        </li>)}</ol>
      </>}
    </section>}
  </>;
}
