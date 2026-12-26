import { Fragment, memo, useEffect, useRef, useState } from "react";
import { Clock, RotateCcw, Check, Copy, FileText, GitFork, Globe, ListChecks, NotebookPen, ScanEye, Shuffle, Wrench, X, Pencil, Plug, Search, Terminal, CloudOff, MoonStar } from "lucide-react";
import type { Step } from "../../app/localOpenCode";
import type { Block } from "../../types";
import { useLang } from "../../app/i18n";
import { copyText } from "../../app/copyText";
import type { TeamRun } from "../../app/sessions";
import type { Quote } from "../../app/quotes";
import { QuotedText, SelectionReply } from "./Quotes";
import { ChangeList } from "./Changes";
import { Markdown } from "./Markdown";
import { RunCard } from "./RunCard";
import { formatElapsed } from "./elapsed";
import { JournalView } from "./JournalView";
import { Shots } from "./Shots";

// Long pasted prompts stay readable without pushing the answer off the screen.
function Bubble({ text, quotes, images, files }: { text: string; quotes?: Quote[]; images?: string[]; files?: string[] }) {
  const { t } = useLang();
  const [open, setOpen] = useState(false);
  const long = text.length > 1200 || text.split("\n").length > 14;
  return <div className="bubble">
    {quotes?.map(q => <div key={q.id} className="quoted-reply">
      <QuotedText quote={q} />
      {q.comment && <div>{q.comment}</div>}
    </div>)}
    {!!images?.length && <div className="bubble-images">{images.map((src, i) =>
      <img key={i} src={src} alt={t("pictureOf", { n: i + 1 })} />)}</div>}
    {!!files?.length && <div className="bubble-files">{files.map((name, i) =>
      <span key={i} className="attach-chip" title={name}><FileText size={13} /><span className="attach-name">{name}</span></span>)}</div>}
    <div className={long && !open ? "clipped" : undefined}>{text}</div>
    {long && <button type="button" onClick={() => setOpen(!open)}>{t(open ? "showLess" : "showAll")}</button>}</div>;
}

const stepIcon = { read: FileText, search: Search, edit: Pencil, run: Terminal, fetch: Globe, web: Globe, use: Plug, busy: Clock, limit: Clock, check: ListChecks, away: CloudOff };
const stepName = { read: "stepRead", search: "stepSearch", edit: "stepEdit", run: "stepRun", fetch: "stepFetch", web: "stepWeb", use: "stepUse", busy: "stepBusy", limit: "stepLimit", check: "stepVerify", away: "stepAway" } as const;

function WorkingIndicator({startedAt, step}: {startedAt:number; step?: Step}) {
  const { t } = useLang();
  const seconds = () => Math.max(0, Math.floor((Date.now() - startedAt) / 1000));
  const [elapsed, setElapsed] = useState(seconds);
  useEffect(() => {
    const id = window.setInterval(() => setElapsed(seconds()), 1000);
    return () => window.clearInterval(id);
  }, [startedAt]);
  const Icon = step && stepIcon[step.kind];
  return <div className="working">
    <span className="dots3"><i /><i /><i /></span>
    {t("working", { seconds: formatElapsed(elapsed) })}
    {step && Icon && <span className="working-step" title={step.text}><Icon size={13} />{t(stepName[step.kind])}<code>{step.text}</code></span>}
  </div>;
}

// Heard, not seen: a screen reader learns that an answer has begun and ended. Silent until something changes.
function ReplyState({ working }: { working: boolean }) {
  const { t } = useLang();
  const first = useRef(working);
  const [changed, setChanged] = useState(false);
  useEffect(() => { if (working !== first.current) setChanged(true); }, [working]);
  return <div role="status" className="sr-only">{changed && t(working ? "replyStarted" : "replyEnded")}</div>;
}

const noRuns: TeamRun[] = [];

function MessageList({
  blocks,
  runs = noRuns,
  onOpenAgent, onQuote, quoteSource,
  onResume,
  working, step,
  startedAt,
  autoScroll,
  onUndo,
  undoBusy = false,
  onBranch, onNotes, onCheckSetup, onReview, reviewer, onFix, onRetry, onConnect,
}: {
  blocks: Block[];
  runs?: TeamRun[];
  onQuote: (text: string, source: string) => void;
  quoteSource?: string;
  onOpenAgent?: (run: string, index: number) => void;
  onResume?: (run: string) => void;
  working: boolean;
  step?: Step;
  startedAt: number;
  autoScroll: boolean;
  onUndo?: (index: number) => Promise<string | undefined>;
  // Some chat of this project is working, so its files may be changing.
  undoBusy?: boolean;
  // Another chat that starts from this place.
  onBranch?: (index: number) => void;
  // Asks the agent to write down the work in the notes of the project.
  onNotes?: () => void;
  // Offered under edits while the project has no check of its own.
  onCheckSetup?: () => void;
  // Another model looks at a reply. "reviewer" is its name.
  onReview?: (index: number) => void;
  reviewer?: string;
  // Hands what the check or the other model found to the agent.
  onFix?: (index: number) => void;
  // Sends the message of a failed reply again.
  onRetry?: (index: number) => void;
  // Set while there is no model to answer: a new chat says what to do first.
  onConnect?: () => void;
}) {
  const { t } = useLang();
  // Runs saved by older versions do not know their reply.
  const lastReply = blocks.map(b => b.type).lastIndexOf("assistant");
  const ref = useRef<HTMLDivElement>(null);
  // Follow new text only while the reader is at the bottom.
  const follow = useRef(true);
  const [copiedAt, setCopiedAt] = useState<number | null>(null);
  const [refusedAt, setRefusedAt] = useState<number | null>(null);

  useEffect(() => {
    if (!autoScroll || !follow.current) return;
    ref.current?.scrollTo({ top: ref.current.scrollHeight });
  }, [blocks, working, autoScroll, runs]);

  const copyBlock = async (index: number, text: string) => {
    const show = await copyText(text) ? setCopiedAt : setRefusedAt;
    show(index);
    setTimeout(() => show((cur) => (cur === index ? null : cur)), 1500);
  };

  return (
    <div className="chat-scroll" ref={ref} onScroll={e => {
      const el = e.currentTarget;
      follow.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
    }}>
      <SelectionReply root={ref} source={quoteSource} onQuote={onQuote} />
      <ReplyState working={working} />
      <div className="chat-col">
        {blocks.length === 0 && !working && (
          <div className="empty-chat">{t(onConnect ? "emptyConnect" : "emptySession")}
            {onConnect && <button type="button" className="set-btn primary empty-connect" onClick={onConnect}>{t("connectModel")}</button>}
          </div>
        )}
        {blocks.map((b, i) => {
          if (b.type === "user")
            return (
              <div key={i} className="block user">
                <Bubble text={b.text} quotes={b.quotes} images={b.images} files={b.files} />
                {onBranch && <button type="button" className="reply-copy user-branch" title={t("branchHint")} onClick={() => onBranch(i)}><GitFork size={13} />{t("branchEdit")}</button>}
              </div>
            );
          if (b.type === "assistant")
            return (
              <Fragment key={i}>
              {onOpenAgent && runs.filter(run => (run.at ?? lastReply) === i).reverse().map(run => <RunCard key={run.id} run={run} onOpen={onOpenAgent}
                onResume={run.at === blocks.length - 1 ? onResume : undefined} />)}
              <div className="block assistant">
                {/* Changes appear here as each edit lands, above the reply text,
                    instead of one heap collected at the very end. */}
                {!!b.changes?.length && <ChangeList changes={b.changes} live={working && i === lastReply}
                  undo={onUndo && b.undo ? { undone: !!b.undone, disabled: undoBusy, run: () => onUndo(i) } : undefined} />}
                {b.away?.on && <p className="reviewed away-on"><MoonStar size={15} />{t("awayOn")}</p>}
                {b.swap && <p className="reviewed swapped"><Shuffle size={15} />{b.swap}</p>}
                {b.review && <p className="reviewed"><ScanEye size={13} />{t("reviewedBy", { model: b.review })}</p>}
                <Markdown text={b.text || (b.cut && !working ? t("interruptedReply") : "")} />
                {!!b.shots?.length && <Shots ids={b.shots} />}
                {b.check && <details className={b.check.ok ? "check-result" : "check-result bad"}>
                  <summary>{b.check.ok ? <Check size={14} /> : <X size={14} />}{t(b.check.broken ? "checkBroken" : b.check.ok ? "checkPassed" : "checkBad")}<code>{b.check.command}</code></summary>
                  <pre>{b.check.output || t("checkSilent")}</pre>
                </details>}
                <div className="reply-actions">
                {onRetry && (b.failed || b.cut) && !b.review && !working && i === blocks.length - 1 && !(onResume && runs.some(run => run.at === i)) && <button type="button" className="reply-copy"
                  onClick={() => onRetry(i)}><RotateCcw size={13} />{t("retryReply")}</button>}
                {b.text && <button type="button" className="reply-copy"
                  onClick={() => void copyBlock(i, b.text)}>
                  {copiedAt === i ? <Check size={13} /> : <Copy size={13} />}
                  {t(copiedAt === i ? "copied" : refusedAt === i ? "copyFailed" : "copy")}
                </button>}
                {onBranch && b.text && !(working && i === lastReply) && <button type="button" className="reply-copy" title={t("branchHint")}
                  onClick={() => onBranch(i)}><GitFork size={13} />{t("branch")}</button>}
                {onFix && !working && i === blocks.length - 1 && (b.review || (b.check && !b.check.ok && !b.check.broken)) && <button type="button" className="reply-copy"
                  onClick={() => onFix(i)}><Wrench size={13} />{t("fixFound")}</button>}
                {onReview && reviewer && b.text && !b.review && !working && i === blocks.length - 1 && <button type="button" className="reply-copy" title={t("reviewHint", { model: reviewer })}
                  onClick={() => onReview(i)}><ScanEye size={13} />{t("reviewAsk")}</button>}
                {onCheckSetup && !!b.changes?.length && !working && i === blocks.length - 1 && <button type="button" className="reply-copy" title={t("checkText")}
                  onClick={onCheckSetup}><ListChecks size={13} />{t("checkTitle")}</button>}
                {b.stale && onNotes && !working && i === blocks.length - 1 && <button type="button" className="reply-copy" title={t("notesHint")}
                  onClick={onNotes}><NotebookPen size={13} />{t("notesUpdate")}</button>}
                {b.journal && <JournalView id={b.journal} live={working && i === lastReply} />}
                </div>
              </div>
              </Fragment>
            );
          if (b.type === "tools")
            return (
              <div key={i} className="block tools">
                {b.segs.map((s, j) => (s.b ? <b key={j}>{s.t}</b> : <span key={j}>{s.t}</span>))}
              </div>
            );
          if (b.type === "changed")
            return (
              <div key={i} className="block changed">
                {t("changed")}<b>{b.count}</b> {t("filesWord")}
              </div>
            );
          return (
            <div key={i} className="block note">
              {b.text}
              <button
                type="button"
                aria-label={t(copiedAt === i ? "copied" : refusedAt === i ? "copyFailed" : "copy")}
                title={t(copiedAt === i ? "copied" : refusedAt === i ? "copyFailed" : "copy")}
                onClick={() => void copyBlock(i, b.text)}
              >
                {copiedAt === i ? <Check size={13} /> : <Copy size={13} />}
              </button>
            </div>
          );
        })}
        {working && <WorkingIndicator key={startedAt} startedAt={startedAt} step={step} />}
      </div>
    </div>
  );
}

export default memo(MessageList);
