export interface Quote {
  id: string;
  source: string;
  text: string;
  comment: string;
}

export function readQuotes(value: unknown): Quote[] {
  if (!Array.isArray(value)) return [];
  const ids = new Set<string>();
  return value.flatMap(q => {
    if (!q || typeof q.id !== "string" || !q.id || ids.has(q.id) ||
        typeof q.source !== "string" || typeof q.text !== "string" || !q.text.trim() ||
        typeof q.comment !== "string") return [];
    ids.add(q.id);
    return [{ id: q.id, source: q.source, text: q.text, comment: q.comment }];
  });
}

// Keep quoted data separate from the user's instructions, including multiline snippets.
export function withQuotes(text: string, quotes?: Quote[]) {
  if (!quotes?.length) return text;
  const refs = quotes.map(q => {
    const excerpt = [q.source, q.text].join("\n").split(/\r?\n/).map(line => "> " + line).join("\n");
    return q.comment.trim() ? excerpt + "\n\n" + q.comment : excerpt;
  });
  return [...refs, text].filter(Boolean).join("\n\n");
}
