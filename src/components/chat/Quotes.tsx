import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";
import { createPortal } from "react-dom";
import { Reply, X } from "lucide-react";
import { useLang } from "../../app/i18n";
import type { Quote } from "../../app/quotes";

type SelectionInfo = { text: string; source: string; left: number; top: number };

export function SelectionReply({ root, source, onQuote }: {
  root: RefObject<HTMLDivElement | null>;
  source?: string;
  onQuote: (text: string, source: string) => void;
}) {
  const { t } = useLang();
  const [selected, setSelected] = useState<SelectionInfo>();
  useEffect(() => {
    const clear = () => setSelected(undefined);
    const update = () => {
      const selection = window.getSelection();
      if (!root.current || !selection || selection.isCollapsed || !selection.rangeCount) return clear();
      const range = selection.getRangeAt(0);
      const node = range.commonAncestorContainer;
      const el = node instanceof Element ? node : node.parentElement;
      const block = el?.closest(".md, .bubble, .diff");
      if (!block || !root.current.contains(block) || el?.closest("button, input, textarea")) return clear();
      const text = selection.toString();
      const rect = range.getBoundingClientRect();
      const bounds = root.current.getBoundingClientRect();
      if (!text.trim() || !rect.height || rect.bottom <= bounds.top || rect.top >= bounds.bottom) return clear();
      const top = rect.top > bounds.top + 42 ? rect.top - 39 : Math.min(rect.bottom + 5, bounds.bottom - 37);
      setSelected({ text, top, left: Math.min(bounds.right - 145, Math.max(bounds.left + 6, rect.left)),
        source: source ?? t(block.closest(".user") ? "you" : "assistant") });
    };
    const escape = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !window.getSelection()?.isCollapsed && root.current?.contains(window.getSelection()?.anchorNode ?? null)) {
        e.stopPropagation();
        window.getSelection()?.removeAllRanges();
        clear();
      }
    };
    document.addEventListener("selectionchange", update);
    document.addEventListener("keydown", escape);
    const viewport = root.current;
    viewport?.addEventListener("scroll", update, true);
    window.addEventListener("resize", update);
    return () => {
      document.removeEventListener("selectionchange", update);
      document.removeEventListener("keydown", escape);
      viewport?.removeEventListener("scroll", update, true);
      window.removeEventListener("resize", update);
    };
  }, [root, source, t]);
  if (!selected) return null;
  return createPortal(
    <button type="button" className="selection-reply" style={{ left: selected.left, top: selected.top }}
      onMouseDown={e => e.preventDefault()} onClick={() => {
        window.getSelection()?.removeAllRanges();
        setSelected(undefined);
        onQuote(selected.text, selected.source);
      }}>
      <Reply size={14} />{t("replySelection")}
    </button>, document.body,
  );
}

export function QuotedText({ quote }: { quote: Quote }) {
  return <details className="quoted-text">
    <summary title={quote.source}><Reply size={13} /><strong>{quote.source}</strong><span>{quote.text}</span></summary>
    <blockquote>{quote.text}</blockquote>
  </details>;
}

export function QuoteEditor({ quotes, onQuotes, focusQuote, busy, send }: {
  quotes: Quote[];
  onQuotes: (next: Quote[]) => void;
  focusQuote: RefObject<string>;
  busy: boolean;
  send: () => void;
}) {
  const { t } = useLang();
  const list = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (!focusQuote.current) return;
    const index = quotes.findIndex(q => q.id === focusQuote.current);
    const input = list.current?.querySelectorAll("textarea")[index];
    if (!input) return;
    focusQuote.current = "";
    input.focus({ preventScroll: true });
    input.scrollIntoView({ block: "nearest" });
  }, [quotes, focusQuote]);
  return <div className="quote-editor" ref={list}>
    {quotes.map((q, index) => <div className="quote-item" key={q.id}>
      <QuotedText quote={q} />
      <button className="tb-icon" type="button" disabled={busy}
        aria-label={t("removeQuote") + " " + (index + 1)} title={t("removeQuote")}
        onClick={() => onQuotes(quotes.filter(item => item.id !== q.id))}><X size={14} /></button>
      <textarea rows={1} readOnly={busy} aria-label={t("quoteComment") + " " + (index + 1)}
        value={q.comment} placeholder={t("quoteComment")}
        onChange={event => onQuotes(quotes.map(item => item.id === q.id ? { ...item, comment: event.target.value } : item))}
        onKeyDown={event => {
          if (!event.nativeEvent.isComposing && event.key === "Enter" && !event.shiftKey) {
            event.preventDefault();
            send();
          }
        }} />
    </div>)}
  </div>;
}
