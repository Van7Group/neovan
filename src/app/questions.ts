// Questions the agent asks with ready answers. The engine sends them as a form (ACP elicitation).
export interface Question {
  id: string;
  title: string;
  text: string;
  many: boolean;
  // The user may answer in their own words.
  own: boolean;
  options: { value: string; label: string; about: string }[];
}
export type Picked = Record<string, { picked: string[]; own: string }>;
export type Reply = Record<string, string | string[]>;

type Field = { type?: string; title?: string; description?: string; oneOf?: unknown[]; items?: { anyOf?: unknown[] } };
const text = (value: unknown) => typeof value === "string" ? value : "";

// Undefined when the form asks for something this app cannot show.
export function readQuestions(schema: unknown): Question[] | undefined {
  const fields = Object.entries((schema as { properties?: Record<string, Field> } | undefined)?.properties ?? {});
  const names = new Set(fields.map(([id]) => id));
  const extra = (id: string) => id.endsWith("_custom") && names.has(id.slice(0, -7));
  const found: Question[] = [];
  for (const [id, field] of fields) {
    if (extra(id)) continue;
    const many = field?.type === "array", raw = many ? field.items?.anyOf : field?.oneOf;
    if (!field || (!many && field.type !== "string") || !Array.isArray(raw) || !raw.length) return undefined;
    const options = raw.map(o => o as { const?: unknown; title?: unknown; description?: unknown })
      .map(o => ({ value: text(o?.const), label: text(o?.title) || text(o?.const), about: text(o?.description) }));
    if (options.some(o => !o.value)) return undefined;
    found.push({ id, title: text(field.title), text: text(field.description) || text(field.title), many, own: names.has(id + "_custom"), options });
  }
  return found.length ? found : undefined;
}

export function reply(questions: Question[], picked: Picked): Reply {
  const result: Reply = {};
  for (const { id, many, own } of questions) {
    const words = own ? picked[id]?.own.trim() : "", chosen = picked[id]?.picked ?? [];
    if (words) result[id + "_custom"] = words;
    if (many && chosen.length) result[id] = chosen;
    if (!many && chosen.length && !words) result[id] = chosen[0];
  }
  return result;
}

// Kept in the reply, so the answers stay in the chat and its history.
export const summary = (questions: Question[], answers: Reply) => questions.flatMap(q => {
  const said = [answers[q.id], answers[q.id + "_custom"]].flat().filter(Boolean);
  return said.length ? [`**${q.text}** ${said.join(", ")}\n\n`] : [];
}).join("");
