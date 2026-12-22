// OpenCode 2 server plugin. Work on the outbound view, never the session store.
// Only replace successful, identical results of the same read-only call.
// No new tools, permissions, file access, network requests or persistent cache.
const lookups = new Set(["read", "glob", "grep"]);
const duplicate = "[Exact duplicate. Full result appears later in this context.]";

export function compact(messages) {
  const calls = new Map();
  for (const msg of messages) {
    if (!Array.isArray(msg.content)) continue;
    for (const part of msg.content) {
      if (part.type !== "tool-call" || !part.id || part.input == null || !lookups.has(part.name)) continue;
      calls.set(part.id, JSON.stringify([part.name, part.input]));
    }
  }
  if (!calls.size) return messages;
  const seen = new Map();
  const output = messages.slice();
  for (let i = messages.length - 1; i >= 0; --i) {
    const msg = messages[i];
    if (!Array.isArray(msg.content)) continue;
    for (let j = msg.content.length - 1; j >= 0; --j) {
      const part = msg.content[j];
      if (part.type !== "tool-result" || part.result?.type !== "text" ||
          part.isError || part.error || !calls.has(part.id)) continue;
      const text = part.result.value;
      const key = calls.get(part.id);
      if (typeof text !== "string" || text.length < 512) { seen.delete(key); continue; }
      if (seen.get(key) === text) {
        if (output[i] === msg) output[i] = {...msg, content: msg.content.slice()};
        output[i].content[j] = {...part, result: {...part.result, value: duplicate}};
      }
      seen.set(key, text);
    }
  }
  return output;
}

export default {
  id: "neovan-context",
  async setup(ctx) {
    await ctx.session.hook("context", event => {
      if (Array.isArray(event.messages)) event.messages = compact(event.messages);
    });
  },
};
