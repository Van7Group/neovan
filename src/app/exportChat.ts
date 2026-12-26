import type { Block } from "../types";

// A chat as a Markdown file for people. File contents and pictures stay in the app, their names are listed.
export function chatMarkdown(title: string, blocks: Block[], words: { you: string; agent: string; files: string; pictures: string; changed: string; check: string }) {
  const parts = ["# " + title.replace(/\s+/g, " ").trim()];
  for (const b of blocks) {
    if (b.type === "user") {
      const quotes = b.quotes?.map(q => "> " + q.source + "\n" + q.text.split("\n").map(l => "> " + l).join("\n") + (q.comment ? "\n\n" + q.comment : "")) ?? [];
      parts.push("## " + words.you, ...quotes, b.text,
        b.files?.length ? words.files + ": " + b.files.join(", ") : "", b.images?.length ? words.pictures + ": " + b.images.length : "");
    } else if (b.type === "assistant") {
      parts.push("## " + (b.review ?? b.by ?? words.agent), b.text,
        b.changes?.length ? words.changed + ":\n\n" + b.changes.map(c => "- `" + c.path + "` +" + c.added + " -" + c.removed).join("\n") : "",
        b.check ? words.check + ": `" + b.check.command + "` " + (b.check.ok ? "OK" : "FAILED") : "");
    } else if (b.type === "note") parts.push(b.text);
  }
  return parts.filter(p => p.trim()).join("\n\n") + "\n";
}

// A name Windows accepts.
export const exportName = (title: string, at = new Date()) =>
  (title.replace(/[\\/:*?"<>|\u0000-\u001f]+/g, " ").replace(/\s+/g, " ").trim().slice(0, 60).replace(/[. ]+$/, "") || "chat") + " " + at.toISOString().slice(0, 10) + ".md";
