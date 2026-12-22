import { test } from "node:test";
import assert from "node:assert/strict";
import { withFallback } from "../src/app/fallback.ts";
import { spareModels } from "../src/app/ratings.ts";

const no = () => false;
test("a limit moves the work to the next model and is remembered", async () => {
  const limits = new Map(), used = [];
  const until = Date.now() + 60_000;
  const attempt = async (model, retry) => { used.push([model, retry]); return model === "a" ? { name: "a", until, free: true } : model === "b" ? 429 : "ok"; };
  assert.equal(await withFallback(["a", "b", "a", "c"], limits, no, attempt), "ok");
  assert.deepEqual(used, [["a", false], ["b", true], ["c", true]]);
  assert.equal(await withFallback(["a", "b", "c"], limits, no, attempt), "ok");
  assert.deepEqual(used.at(-1), ["c", false]);
  assert.equal(used.length, 4);
});
test("other failures are final and a stop is respected", async () => {
  for (const outcome of ["localError", 401, 402, "cancelled", "engineTimeout"]) {
    let calls = 0;
    assert.equal(await withFallback(["a", "b"], new Map(), no, async () => { calls++; return outcome; }), outcome);
    assert.equal(calls, 1);
  }
  assert.equal(await withFallback(["a"], new Map(), () => true, async () => assert.fail()), "cancelled");
});
test("when every model is paused the earliest return time is reported without new requests", async () => {
  const now = Date.now(), limits = new Map([["a", now + 90_000], ["b", now + 30_000]]);
  const result = await withFallback(["a", "b"], limits, no, async () => assert.fail());
  assert.equal(result.until, now + 30_000);
  limits.set("a", now - 1);
  assert.equal(await withFallback(["a", "b"], limits, no, async () => "ok"), "ok");
});
test("spare models are free, spread over providers and never paid", () => {
  const m = (id, free = true, ready = 1) => ({ id, name: id, ready, free });
  const list = [m("opencode/muse-ember-1.1-free"), m("opencode/deepseek-v4.1-flash-1214-free"), m("openrouter/openai/gpt-6", false), m("openrouter/x/y:free"),
    m("openrouter/x/z:free"), m("groq/whisper-large"), m("groq/openai/gpt-oss-120b"), m("nvidia/a", true, 0)];
  const spare = spareModels(list, undefined, 9);
  assert.ok(!spare.includes("openrouter/openai/gpt-6") && !spare.includes("groq/whisper-large") && !spare.includes("nvidia/a"));
  assert.deepEqual(new Set(spare.slice(0, 3).map(id => id.split("/")[0])), new Set(["opencode", "openrouter", "groq"]));
  assert.equal(spare.filter(id => id.startsWith("openrouter/")).length, 2);
});
