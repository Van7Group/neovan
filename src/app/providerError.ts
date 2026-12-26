import { readRate } from "./provider";
import { refusalReason, type RefusalReason } from "./refusal";

export type ProviderFailure = {
  reason: "client" | "free" | "rate" | "denied" | "auth" | "other";
  until?: number;
  estimated?: boolean;
  // Why the request was turned down, when that is known.
  why?: RefusalReason;
};

function pause(headers: Headers, now: number) {
  const retry = headers.get("retry-after")?.trim() ?? "";
  if (/^\d+$/.test(retry)) {
    const until = now + Number(retry) * 1000;
    if (Number.isFinite(new Date(until).getTime())) return { until };
  } else if (/[a-z]/i.test(retry)) {
    const until = Date.parse(retry);
    if (until > now) return { until };
  }

  const ms = headers.get("retry-after-ms")?.trim() ?? "";
  if (/^\d+$/.test(ms) && Number.isFinite(new Date(now + Number(ms)).getTime())) {
    return { until: now + Number(ms) };
  }

  // When both buckets are empty the later reset is the first useful retry.
  let until = now;
  for (const unit of ["requests", "tokens"] as const) {
    const rate = readRate(headers, unit, now);
    if (rate?.remaining === 0 && rate.resetsAt) until = Math.max(until, rate.resetsAt);
  }
  return until > now ? { until } : { until: now + 60_000, estimated: true };
}

function limitReason(text: string) {
  let value: unknown;
  try { value = JSON.parse(text); }
  catch {
    // Not JSON, or cut in the middle. The same marks are looked for in the text itself.
    return /\bFree models work in OpenCode\b/i.test(text) ? "client" : /"(?:type|name|code)"\s*:\s*"(?:RateLimit\.)?FreeUsageLimitError"/.test(text) ? "free" : "rate";
  }
  let free = false;
  const stack = [value];
  while (stack.length) {
    const item = stack.pop();
    if (!item || typeof item !== "object") continue;
    for (const [key, child] of Object.entries(item)) {
      if (key === "message" && typeof child === "string" &&
          /\bFree models work in OpenCode\b/i.test(child)) return "client";
      if (["name", "type", "code"].includes(key) &&
          (child === "FreeUsageLimitError" || child === "RateLimit.FreeUsageLimitError")) free = true;
      if (child && typeof child === "object") stack.push(child);
    }
  }
  return free ? "free" : "rate";
}

// Never expose a server message, even when parsing or reading fails.
async function readBody<T>(body: ReadableStream<Uint8Array>, parse: (text: string) => T, otherwise: T, signal?: AbortSignal): Promise<T> {
  const bytes = new Uint8Array(65_536);
  const reader = body.getReader();
  const cancel = () => { void reader.cancel().catch(() => {}); };
  const timer = setTimeout(cancel, 800);
  signal?.addEventListener("abort", cancel, { once: true });
  try {
    let length = 0;
    while (length < bytes.length) {
      const { value, done } = await reader.read();
      if (done) break;
      if (!value.length) return otherwise;
      // The start of a very long answer still names the reason.
      const part = value.subarray(0, bytes.length - length);
      bytes.set(part, length);
      length += part.length;
    }
    return parse(new TextDecoder().decode(bytes.subarray(0, length)));
  } catch {
    return otherwise;
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", cancel);
    cancel();
    reader.releaseLock();
  }
}

export async function providerError(res: Response, now: number, signal?: AbortSignal): Promise<ProviderFailure> {
  if (res.status >= 400 && res.status < 500 && ![401, 403, 429].includes(res.status) && !signal?.aborted) {
    const text = res.body && !res.body.locked ? await readBody(res.body, said => said, "", signal) : "";
    signal?.throwIfAborted();
    const why = refusalReason(res.status, text);
    return { reason: "other", ...(why && { why }) };
  }
  if (res.status !== 429 || signal?.aborted) {
    if (res.body && !res.body.locked) void res.body.cancel().catch(() => {});
    signal?.throwIfAborted();
    return { reason: res.status === 401 ? "auth" : res.status === 403 ? "denied" : "other" };
  }
  const reason = res.body && !res.body.locked ? await readBody<"client" | "free" | "rate">(res.body, limitReason, "rate", signal) : "rate";
  signal?.throwIfAborted();
  return { reason, ...pause(res.headers, now) };
}
