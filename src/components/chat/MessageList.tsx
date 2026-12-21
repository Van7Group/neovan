import { memo, useEffect, useRef, useState } from "react";
import { Check, Copy } from "lucide-react";
import type { Block } from "../../types";
import { useLang } from "../../app/i18n";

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

function MessageList({
  blocks,
  working,
  startedAt,
  autoScroll,
}: {
  blocks: Block[];
  working: boolean;
  startedAt: number;
  autoScroll: boolean;
}) {
  const { t } = useLang();
  const ref = useRef<HTMLDivElement>(null);
  const [copiedAt, setCopiedAt] = useState<number | null>(null);

  useEffect(() => {
    if (!autoScroll) return;
    ref.current?.scrollTo({ top: ref.current.scrollHeight });
  }, [blocks, working, autoScroll]);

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
    <div className="chat-scroll" ref={ref}>
      <div className="chat-col">
        {blocks.length === 0 && !working && (
          <div className="empty-chat">{t("emptySession")}</div>
        )}
        {blocks.map((b, i) => {
          if (b.type === "user")
            return (
              <div key={i} className="block user">
                <div className="bubble">{b.text}</div>
              </div>
            );
          if (b.type === "assistant")
            return (
              <div key={i} className="block assistant">
                <div>{b.text}</div>
                {b.text && <button type="button" className="reply-copy"
                  onClick={() => void copyBlock(i, b.text)}>
                  {copiedAt === i ? <Check size={13} /> : <Copy size={13} />}
                  {copiedAt === i ? t("copied") : t("copy")}
                </button>}
              </div>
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
