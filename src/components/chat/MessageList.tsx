import { Fragment, memo, useEffect, useRef, useState } from "react";
import { Check, Copy } from "lucide-react";
import type { Block } from "../../types";
import { useLang } from "../../app/i18n";
import type { TeamRun } from "../../app/sessions";
import type { Quote } from "../../app/quotes";
import { QuotedText, SelectionReply } from "./Quotes";
import { ChangeList } from "./Changes";
import { Markdown } from "./Markdown";
import { RunCard } from "./RunCard";

// Long pasted prompts stay readable without pushing the answer off the screen.
function Bubble({ text, quotes }: { text: string; quotes?: Quote[] }) {
  const { t } = useLang();
  const [open, setOpen] = useState(false);
  const long = text.length > 1200 || text.split("\n").length > 14;
  return <div className="bubble">
    {quotes?.map(q => <div key={q.id} className="quoted-reply">
      <QuotedText quote={q} />
      {q.comment && <div>{q.comment}</div>}
    </div>)}
    <div className={long && !open ? "clipped" : undefined}>{text}</div>
    {long && <button type="button" onClick={() => setOpen(!open)}>{t(open ? "showLess" : "showAll")}</button>}</div>;
}

function WorkingIndicator({startedAt}: {startedAt:number}) {
  const { t } = useLang();
  const seconds = () => Math.max(0, Math.floor((Date.now() - startedAt) / 1000));
  const [elapsed, setElapsed] = useState(seconds);
  useEffect(() => {
    const id = window.setInterval(() => setElapsed(seconds()), 1000);
    return () => window.clearInterval(id);
  }, [startedAt]);
  return <div className="working">
    <span className="dots3"><i /><i /><i /></span>
    {t("working", { seconds: elapsed })}
  </div>;
}

const noRuns: TeamRun[] = [];

function MessageList({
  blocks,
  runs = noRuns,
  onOpenAgent, onQuote, quoteSource,
  onResume,
  working,
  startedAt,
  autoScroll,
}: {
  blocks: Block[];
  runs?: TeamRun[];
  onQuote: (text: string, source: string) => void;
  quoteSource?: string;
  onOpenAgent?: (run: string, index: number) => void;
  onResume?: (run: string) => void;
  working: boolean;
  startedAt: number;
  autoScroll: boolean;
}) {
  const { t } = useLang();
  // Runs saved by older versions do not know their reply.
  const lastReply = blocks.map(b => b.type).lastIndexOf("assistant");
  const ref = useRef<HTMLDivElement>(null);
  // Follow new text only while the reader is at the bottom.
  const follow = useRef(true);
  const [copiedAt, setCopiedAt] = useState<number | null>(null);

  useEffect(() => {
    if (!autoScroll || !follow.current) return;
    ref.current?.scrollTo({ top: ref.current.scrollHeight });
  }, [blocks, working, autoScroll, runs]);

  const copyBlock = async (index: number, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedAt(index);
      setTimeout(() => setCopiedAt((cur) => (cur === index ? null : cur)), 1500);
    } catch {
      // clipboard unavailable (permissions): leave the button as-is
    }
  };

  return (
    <div className="chat-scroll" ref={ref} onScroll={e => {
      const el = e.currentTarget;
      follow.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
    }}>
      <SelectionReply root={ref} source={quoteSource} onQuote={onQuote} />
      <div className="chat-col">
        {blocks.length === 0 && !working && (
          <div className="empty-chat">{t("emptySession")}</div>
        )}
        {blocks.map((b, i) => {
          if (b.type === "user")
            return (
              <div key={i} className="block user">
                <Bubble text={b.text} quotes={b.quotes} />
              </div>
            );
          if (b.type === "assistant")
            return (
              <Fragment key={i}>
              {onOpenAgent && runs.filter(run => (run.at ?? lastReply) === i).reverse().map(run => <RunCard key={run.id} run={run} onOpen={onOpenAgent}
                onResume={run.at === blocks.length - 1 ? onResume : undefined} />)}
              <div className="block assistant">
                <Markdown text={b.text} />
                {!!b.changes?.length && <ChangeList changes={b.changes} />}
                {b.text && <button type="button" className="reply-copy"
                  onClick={() => void copyBlock(i, b.text)}>
                  {copiedAt === i ? <Check size={13} /> : <Copy size={13} />}
                  {copiedAt === i ? t("copied") : t("copy")}
                </button>}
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
                aria-label={copiedAt === i ? t("copied") : t("copy")}
                title={copiedAt === i ? t("copied") : t("copy")}
                onClick={() => void copyBlock(i, b.text)}
              >
                {copiedAt === i ? <Check size={13} /> : <Copy size={13} />}
              </button>
            </div>
          );
        })}
        {working && <WorkingIndicator key={startedAt} startedAt={startedAt} />}
      </div>
    </div>
  );
}

export default memo(MessageList);
