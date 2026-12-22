import { useEffect, useState, type ReactNode } from "react";
import library from "mermaid/dist/mermaid.min.js?url";
import { useLang } from "../../app/i18n";

type Mermaid = { initialize: (options: object) => void; render: (id: string, source: string) => Promise<{ svg: string }> };
let loading: Promise<Mermaid> | undefined;
let queue: Promise<unknown> = Promise.resolve();
let count = 0;

// The library is large, so it is fetched from the app itself only when a diagram appears.
function load() {
  return loading ??= new Promise<Mermaid>((resolve, reject) => {
    const script = document.createElement("script");
    script.src = library;
    script.onload = () => resolve((window as unknown as { mermaid: Mermaid }).mermaid);
    script.onerror = () => { loading = undefined; reject(Error("diagram library")); };
    document.head.append(script);
  });
}

// Shown as an image: a drawing from model text can neither run scripts nor load anything.
export default function Diagram({ source, fallback }: { source: string; fallback: ReactNode }) {
  const { t } = useLang();
  const [image, setImage] = useState("");
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let active = true;
    const timer = window.setTimeout(() => {
      if (source.length > 20_000) return setFailed(true);
      const job = queue.then(async () => {
        const mermaid = await load();
        if (!active) return;
        const css = getComputedStyle(document.documentElement);
        const color = (name: string) => css.getPropertyValue(name).trim();
        mermaid.initialize({ startOnLoad: false, securityLevel: "strict", suppressErrorRendering: true, htmlLabels: false,
          flowchart: { htmlLabels: false }, theme: document.documentElement.dataset.mode === "dark" ? "dark" : "neutral",
          themeVariables: { fontFamily: "Segoe UI, sans-serif", lineColor: color("--dim") } });
        const { svg } = await mermaid.render("nv-diagram-" + ++count, source);
        // Images need a real width. Mermaid gives it as a style limit.
        const width = /max-width:\s*([\d.]+)px/.exec(svg)?.[1];
        const sized = width ? svg.replace(/width="100%"/, `width="${width}"`) : svg;
        if (active) { setFailed(false); setImage("data:image/svg+xml;charset=utf-8," + encodeURIComponent(sized)); }
      });
      queue = job.catch(() => { if (active) setFailed(true); });
    }, 300);
    return () => { active = false; window.clearTimeout(timer); };
  }, [source]);
  if (image) return <figure className="diagram"><img src={image} alt={source.slice(0, 200)} /></figure>;
  return <>{failed && <small className="diagram-error">{t("diagramError")}</small>}{fallback}</>;
}
