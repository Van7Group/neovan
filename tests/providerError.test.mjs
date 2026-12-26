import test from "node:test";
import assert from "node:assert/strict";
import { build } from "esbuild";

const { outputFiles } = await build({
  entryPoints: ["src/app/providerError.ts"], bundle: true, format: "esm", write: false,
});
const { providerError } = await import("data:text/javascript;base64," +
  Buffer.from(outputFiles[0].contents).toString("base64"));

const now = Date.UTC(2030, 0, 1);
const response = (body, headers) => new Response(body, { status: 429, headers });

test("only structured reason fields identify the free limit, no raw messages escape", async () => {
  for (const field of ["type", "name", "code"]) {
    const body = JSON.stringify({ error: { data: [{ [field]: "FreeUsageLimitError", message: "private" }] } });
    assert.deepEqual(await providerError(response(body, { "Retry-After": "5" }), now),
      { reason: "free", until: now + 5000 });
  }
  for (const raw of ['{"message":"FreeUsageLimitError"}', "<html>", null]) {
    assert.deepEqual(await providerError(response(raw), now),
      { reason: "rate", until: now + 60000, estimated: true });
  }
});

test("OpenCode hint is distinguished from ordinary limits without returning server text", async () => {
  const body = JSON.stringify({error:{type:"RateLimit.FreeUsageLimitError",
    message:"Free usage limit reached. Free models work in OpenCode (https://opencode.ai); private"}});
  assert.deepEqual(await providerError(response(body,{"retry-after-ms":"4500"}),now),
    {reason:"client",until:now+4500});
});

test("Retry-After wins over reset headers and only exhausted buckets count", async () => {
  const headers = {
    "x-ratelimit-remaining-requests": "0", "x-ratelimit-reset-requests": "2m",
    "x-ratelimit-remaining-tokens": "0", "x-ratelimit-reset-tokens": "180",
    "retry-after": new Date(now + 20000).toUTCString(),
  };
  const parse = () => providerError(response(null, headers), now);
  assert.equal((await parse()).until, now + 20000);
  headers["retry-after"] = "invalid";
  assert.equal((await parse()).until, now + 180000);
  headers["x-ratelimit-remaining-tokens"] = "5";
  assert.equal((await parse()).until, now + 120000);
  headers["retry-after"] = "0";
  assert.equal((await parse()).until, now);
});

test("401, 403 and server errors discard the body without waiting for a reply", async () => {
  for (const [status, reason] of [[401, "auth"], [403, "denied"], [502, "other"]]) {
    let stopped = false;
    const body = new ReadableStream({ cancel() { stopped = true; } });
    assert.deepEqual(await providerError(new Response(body, { status }), now), { reason });
    assert.equal(stopped, true);
  }
});

test("oversize and stalled streams are cancelled and reader locks released", async () => {
  for (const oversized of [true, false]) {
    let stopped = false;
    const body = new ReadableStream({
      start(c) { if (oversized) c.enqueue(new Uint8Array(8193)); },
      cancel() { stopped = true; },
    });
    assert.equal((await providerError(response(body), now)).reason, "rate");
    assert.equal(stopped, true);
    assert.equal(body.locked, false);
  }
});

test("user cancellation reaches a pending error read", async () => {
  const ac = new AbortController();
  const body = new ReadableStream();
  const pending = providerError(response(body), now, ac.signal);
  ac.abort();
  await assert.rejects(pending, { name: "AbortError" });
  assert.equal(body.locked, false);
});

test("the reason is still found in a very long answer", async () => {
  const long = (head, size) => JSON.stringify({ error: { ...head, details: "x".repeat(size) } });
  for (const size of [20_000, 500_000]) assert.equal((await providerError(response(long({ type: "FreeUsageLimitError" }, size)), now)).reason, "free", String(size));
  assert.equal((await providerError(response(long({ message: "FreeUsageLimitError" }, 500_000)), now)).reason, "rate");
});
