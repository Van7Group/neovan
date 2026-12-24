import { test } from "node:test";
import assert from "node:assert/strict";
import { limitedModels, modelBack, limitSummary, profileCandidates, rotationOrder, workerStart, withCandidates, withFallback, routeLabel } from "../src/app/fallback.ts";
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
test("a pre-start unavailable route is skipped without pausing it, and stays final when all are unavailable", async () => {
  const limits = new Map(), used = [];
  const result = await withCandidates(profileCandidates(["m", "s"], [1, 2]), limits, no,
    async ({ model, profile }) => { used.push(profile + ":" + model); return profile === 1 && model === "m" ? "unavailable" : "ok"; });
  assert.equal(result, "ok");
  assert.deepEqual(used, ["1:m", "2:m"]);
  // No provisional hold or pause is left on the skipped route.
  assert.equal(limits.has("1:m"), false);
  // Every route unavailable before starting: that outcome is the final answer.
  assert.equal(await withFallback(["a", "b"], new Map(), no, async () => "unavailable"), "unavailable");
  // A limit still wins the report over unavailable routes when nothing ran.
  const until = Date.now() + 60_000;
  const mixed = await withCandidates(profileCandidates(["m"], [1, 2]), new Map(), no,
    async ({ profile }) => profile === 1 ? "unavailable" : { name: "m", until, free: true });
  assert.equal(mixed.until, until);
});
test("the limit summary counts every paused route across profiles, soonest first", () => {
  const now = Date.now();
  const summary = limitSummary(new Map([
    ["1:a", now + 90_000], ["2:a", now + 30_000], ["1:b", now + 60_000], ["3:c", now - 1],
  ]), now);
  assert.equal(summary.paused, 3);
  assert.deepEqual(summary.routes.map(r => r.key), ["2:a", "1:b", "1:a"]);
  assert.equal(summary.next.key, "2:a");
  assert.equal(limitSummary(new Map(), now).next, undefined);
});
test("limits are grouped by model, and a model that answers now is not at its limit", async () => {
  const now = Date.now(), limits = new Map([["1:a", now + 90_000], ["2:a", now + 30_000], ["1:b", now + 60_000]]);
  assert.deepEqual(limitedModels(limits, now), [
    { model: "a", until: now + 30_000, routes: [{ profile: 2, until: now + 30_000 }, { profile: 1, until: now + 90_000 }] },
    { model: "b", until: now + 60_000, routes: [{ profile: 1, until: now + 60_000 }] }]);
  assert.equal(modelBack(limits, "a", [1, 2], now), now + 30_000);
  assert.equal(modelBack(limits, "a", [1, 2, 3], now), undefined);
  assert.equal(modelBack(limits, "c", [1], now), undefined);
  await withFallback(["3:a"], limits, no, async () => {
    assert.ok(limits.get("3:a") > now);
    assert.equal(limitSummary(limits, now).paused, 3);
    return { name: "a", until: now + 50_000, free: true };
  });
  assert.equal(limitSummary(limits, now).paused, 4);
});
test("when every model is paused the earliest return time is reported without new requests", async () => {
  const now = Date.now(), limits = new Map([["a", now + 90_000], ["b", now + 30_000]]);
  const result = await withFallback(["a", "b"], limits, no, async () => assert.fail());
  assert.equal(result.until, now + 30_000);
  limits.set("a", now - 1);
  assert.equal(await withFallback(["a", "b"], limits, no, async () => "ok"), "ok");
});
test("rotation puts the selected profile first and drops duplicates", () => {
  assert.deepEqual(rotationOrder(2, [1, 2, 3, 2]), [2, 1, 3]);
  assert.deepEqual(rotationOrder(0, []), [0]);
});
test("profile candidates try the same model on the next profile before spare models", () => {
  const candidates = profileCandidates(["m", "s1", "s2", "s1"], [2, 1, 3]);
  assert.deepEqual(candidates.map(c => [c.value.profile, c.value.model]),
    [[2, "m"], [1, "m"], [3, "m"], [2, "s1"], [1, "s1"], [3, "s1"], [2, "s2"], [1, "s2"], [3, "s2"]]);
  assert.deepEqual(profileCandidates(["m"], []), []);
});
test("a worker start offset keeps the lead separate and wraps over profiles", () => {
  assert.deepEqual([1, 2, 3, 4, 5, 6].map(slot => workerStart(slot, 3)), [1, 2, 0, 1, 2, 0]);
  assert.equal(workerStart(1, 1), 0);
  const candidates = profileCandidates(["m"], [10, 20, 30], workerStart(2, 3));
  assert.deepEqual(candidates.map(c => c.value.profile), [30, 10, 20]);
});
test("a limit pauses only that profile and model, the same model elsewhere still runs", async () => {
  const limits = new Map(), used = [];
  const until = Date.now() + 60_000;
  const candidates = profileCandidates(["m"], [1, 2]);
  const attempt = async ({ model, profile }) => { used.push(profile + ":" + model); return profile === 1 ? { name: model, until, free: true } : "ok"; };
  assert.equal(await withCandidates(candidates, limits, no, attempt), "ok");
  assert.deepEqual(used, ["1:m", "2:m"]);
  used.length = 0;
  assert.equal(await withCandidates(candidates, limits, no, attempt), "ok");
  assert.deepEqual(used, ["2:m"]);
  const paused = await withCandidates(candidates, new Map(candidates.map(c => [c.key, until])), no, async () => assert.fail());
  assert.equal(paused.until, until);
  assert.equal(paused.name, "m");
});
test("when every route is paused the earliest one is named, whoever it is", async () => {
  const now = Date.now();
  const candidates = [
    { key: "1:a", label: "a", value: "a" },
    { key: "2:b", label: "b", value: "b" },
  ];
  const limits = new Map([["1:a", now + 90_000], ["2:b", now + 30_000]]);
  const paused = await withCandidates(candidates, limits, no, async () => assert.fail());
  assert.equal(paused.name, "b");
  assert.equal(paused.until, now + 30_000);
});
test("parallel chats do not both take a route before its limit is recorded", async () => {
  const limits = new Map();
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  const first = withFallback(["a", "b"], limits, no, async model => {
    if (model === "a") { await gate; return 429; }
    return "ok";
  });
  // The first attempt is in flight: a second chat must see "a" as held and go to "b".
  const seen = [];
  const second = await withFallback(["a", "b"], limits, no, async model => { seen.push(model); return "ok"; });
  assert.equal(second, "ok");
  assert.deepEqual(seen, ["b"]);
  release();
  assert.equal(await first, "ok");
  // The limit is recorded for real, the successful route's hold is cleared.
  assert.ok(limits.get("a") > Date.now());
  assert.ok(!(limits.get("b") > Date.now()));
});
test("every attempt is reported to the recorder with its own candidate", async () => {
  const attempts = [];
  const result = await withCandidates(profileCandidates(["m"], [1, 2]), new Map(), no,
    async ({ profile }) => profile === 1 ? 429 : "ok",
    (candidate, outcome) => attempts.push([candidate.key, outcome]));
  assert.equal(result, "ok");
  assert.deepEqual(attempts, [["1:m", 429], ["2:m", "ok"]]);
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
test("routeLabel splits a profile:model pause key and leaves other shapes intact", () => {
  assert.deepEqual(routeLabel("2:opencode/muse-ember-1.1-free"), { profile: 2, model: "opencode/muse-ember-1.1-free" });
  assert.deepEqual(routeLabel("0:opencode/x-free"), { profile: 0, model: "opencode/x-free" });
  // A bare model key (withFallback) or an unexpected shape keeps the whole string.
  assert.deepEqual(routeLabel("opencode/muse-ember-1.1-free"), { profile: null, model: "opencode/muse-ember-1.1-free" });
  assert.deepEqual(routeLabel("weird"), { profile: null, model: "weird" });
});
