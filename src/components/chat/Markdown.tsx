import { lazy, memo, Suspense, useMemo, useState } from "react";
import { Check, ChevronRight, Copy, ImageOff, X } from "lucide-react";
import ReactMarkdown, { type Components } from "react-markdown";
import remarkGfm from "remark-gfm";
import { useLang } from "../../app/i18n";
import { copyText } from "../../app/copyText";

const Diagram = lazy(() => import("./Diagram"));

function Code({ text, language }: { text: string; language: string }) {
  const { t } = useLang();
  const [state, setState] = useState<"copy" | "copied" | "copyFailed">("copy");
  return <div className="code-block">
    <header><span>{language}</span><button type="button" aria-label={t(state)} title={t(state)}
      onClick={() => void copyText(text).then(ok => {
        setState(ok ? "copied" : "copyFailed");
        window.setTimeout(() => setState("copy"), 1500);
      })}>{state === "copied" ? <Check size={13} /> : state === "copyFailed" ? <X size={13} /> : <Copy size={13} />}</button></header>
    <pre><code>{text}</code></pre>
  </div>;
}

// Shown in place of a picture, which is never loaded from the network.
function Picture({ alt }: { alt?: string }) {
  const { t } = useLang();
  return <span className="md-image"><ImageOff size={13} />{alt || t("pictureHidden")}</span>;
}

// Model output is untrusted. Raw HTML is not rendered, remote images are never requested
// and links open outside the app window.
const components: Components = {
  a: ({ href, children }) => /^https?:\/\//.test(href ?? "")
    ? <a href={href} title={href} target="_blank" rel="noreferrer">{children}</a> : <span>{children}</span>,
  img: ({ alt }) => <Picture alt={alt} />,
  table: ({ children }) => <div className="md-table"><table>{children}</table></div>,
  pre: ({ node }) => {
    const code = node?.children[0];
    if (!code || code.type !== "element") return null;
    const text = code.children.map(c => c.type === "text" ? c.value : "").join("").replace(/\n$/, "");
    const names = code.properties.className;
    const language = Array.isArray(names) ? String(names[0]).replace("language-", "") : "";
    const plain = <Code text={text} language={language} />;
    return language === "mermaid" ? <Suspense fallback={plain}><Diagram source={text} fallback={plain} /></Suspense> : plain;
  },
};

type Part = { tools: { ok: boolean; name: string }[] } | { text: string };

// Tool results arrive as lines such as "✓ src/a.ts". Show them as a quiet group.
export function splitTools(text: string): Part[] {
  const parts: Part[] = [];
  let fence = false;
  for (const line of text.split("\n")) {
    if (/^\s*(```|~~~)/.test(line)) fence = !fence;
    const tool = fence ? null : /^([✓✗]) (.+)$/.exec(line);
    const last = parts.at(-1);
    if (tool) {
      const item = { ok: tool[1] === "✓", name: tool[2] };
      if (last && "tools" in last) last.tools.push(item); else parts.push({ tools: [item] });
    } else if (last && "text" in last) last.text += "\n" + line;
    else if (line.trim()) parts.push({ text: line });
  }
  return parts;
}

function Tools({ items }: { items: { ok: boolean; name: string }[] }) {
  const { t } = useLang();
  const row = (item: { ok: boolean; name: string }, i: number) => <li key={i} data-ok={item.ok}>
    {item.ok ? <Check size={13} role="img" aria-label={t("runDone")} /> : <X size={13} role="img" aria-label={t("runFailed")} />}<span title={item.name}>{item.name}</span></li>;
  if (items.length <= 3) return <ul className="tool-lines">{items.map(row)}</ul>;
  return <details className="tool-group"><summary><ChevronRight size={13} />{t("actionsLabel")}<small>{items.length}</small></summary>
    <ul className="tool-lines">{items.map(row)}</ul></details>;
}

export const Markdown = memo(function Markdown({ text }: { text: string }) {
  const parts = useMemo(() => splitTools(text), [text]);
  return <div className="md">{parts.map((part, i) => "tools" in part ? <Tools key={i} items={part.tools} />
    : <ReactMarkdown key={i} remarkPlugins={[remarkGfm]} components={components}>{part.text}</ReactMarkdown>)}</div>;
});
