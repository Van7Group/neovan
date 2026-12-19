import { useEffect, useRef, useState } from "react";
import { Check, Copy } from "lucide-react";
import type { Block } from "../../types";

export default function MessageList({
  blocks,
  working,
  elapsed,
  autoScroll,
}: {
  blocks: Block[];
  working: boolean;
  elapsed: number;
  autoScroll: boolean;
}) {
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
          <div className="empty-chat">Новая сессия. Напишите сообщение ниже.</div>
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
                {b.text}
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
                Изменено<b>{b.count}</b> файлов
              </div>
            );
          return (
            <div key={i} className="block note">
              {b.text}
              <button
                type="button"
                aria-label={copiedAt === i ? "Скопировано" : "Копировать"}
                title={copiedAt === i ? "Скопировано" : "Копировать"}
                onClick={() => void copyBlock(i, b.text)}
              >
                {copiedAt === i ? <Check size={13} /> : <Copy size={13} />}
              </button>
            </div>
          );
        })}
        {working && (
          <div className="working">
            <span className="dots3"><i /><i /><i /></span>
            Работаю… {elapsed} с
          </div>
        )}
      </div>
    </div>
  );
}
