import { test } from "node:test";
import assert from "node:assert/strict";
import { readRefusal, refusalReason, refused } from "../src/app/refusal.ts";
import { profileCandidates, withCandidates } from "../src/app/fallback.ts";
import { reviewerFor, spareModels } from "../src/app/ratings.ts";
import { orchestrate } from "../src/app/orchestrator.ts";

const no = () => false;

test("a refusal keeps the status and a short reason, never the words of the server", () => {
  assert.equal(refusalReason(400, "`reasoning_format` is not supported with this model"), "parameter");
  assert.equal(refusalReason(400, "The model `x` does not exist or you do not have access to it"), "model");
  assert.equal(refusalReason(404, ""), "model");
  assert.equal(refusalReason(402, ""), "credit");
  assert.equal(refusalReason(400, "This model's maximum context length is 8192 tokens"), "length");
  assert.equal(refusalReason(413, ""), "length");
  assert.equal(refusalReason(400, "private words"), undefined);
  assert.equal(refused(400, "parameter"), "refused:400:parameter");
  assert.deepEqual(readRefusal("refused:400:parameter"), { status: 400, reason: "parameter" });
  assert.deepEqual(readRefusal("refused:422"), { status: 422, reason: undefined });
  assert.deepEqual(readRefusal(503), { status: 503, reason: undefined });
  for (const other of ["ok", "unavailable", { name: "a", until: 1 }]) assert.equal(readRefusal(other), undefined);
});

test("a refused request goes on to the next model, not to the same model on other profiles", async () => {
  const used = [];
  const result = await withCandidates(profileCandidates(["groq/allam-2-7b", "openrouter/free"], [6, 7]), new Map(), no,
    async ({ model, profile }) => { used.push(profile + ":" + model); return model.startsWith("groq") ? "refused:400:parameter" : "ok"; });
  assert.equal(result, "ok");
  assert.deepEqual(used, ["6:groq/allam-2-7b", "6:openrouter/free"]);
});

test("an account without credit is not the last word, another profile may have some", async () => {
  const used = [];
  assert.equal(await withCandidates(profileCandidates(["m"], [1, 2]), new Map(), no,
    async ({ profile }) => { used.push(profile); return profile === 1 ? "refused:402:credit" : "ok"; }), "ok");
  assert.deepEqual(used, [1, 2]);
});

test("a limit of the chosen model outranks a refusal of a spare one, and the other way round", async () => {
  const until = Date.now() + 60_000, limit = { name: "chosen", until, free: true };
  const run = answers => withCandidates(profileCandidates(["chosen", "spare"], [1]), new Map(), no, async ({ model }) => answers[model]);
  assert.equal((await run({ chosen: limit, spare: "refused:400:parameter" })).until, until);
  assert.equal(await run({ chosen: "refused:400:length", spare: { ...limit, name: "spare" } }), "refused:400:length");
});

test("Groq models that cannot take the settings of the engine are not picked automatically", () => {
  const m = id => ({ id, name: id, ready: 1, free: true });
  const list = ["groq/allam-2-7b", "groq/llama-3.3-70b-versatile", "groq/openai/gpt-oss-120b", "groq/qwen/qwen3.8-27b", "openrouter/free"].map(m);
  assert.deepEqual(new Set(spareModels(list, {}, 9)), new Set(["groq/openai/gpt-oss-120b", "groq/qwen/qwen3.8-27b", "openrouter/free"]));
  assert.equal(reviewerFor([m("groq/allam-2-7b"), m("opencode/a-free")], m("opencode/a-free"), {}), undefined);
});

test("a reviewer is never a model that may cost money", () => {
  const m = (id, free) => ({ id, name: id, ready: 1, free });
  assert.equal(reviewerFor([m("gpt-4o"), m("gpt-4o-mini")], m("gpt-4o"), {}), undefined);
  assert.equal(reviewerFor([m("gpt-4o"), m("x:free", true)], m("gpt-4o"), {}).id, "x:free");
});

test("one refused worker does not end the team, unless every worker failed", async () => {
  const jobs = JSON.stringify({ jobs: [{ title: "A", task: "a" }, { title: "B", task: "b" }] });
  const run = async outcomes => {
    let last, reviewed = "";
    const result = await orchestrate({ request: "r", stopped: no, cancel() {}, progress: state => { last = state; },
      plan: async () => ({ outcome: "ok", text: jobs }),
      work: async (_, job) => ({ outcome: outcomes[job.title], text: "report" }),
      review: async prompt => { reviewed = prompt; return "ok"; } });
    return { result, last, reviewed };
  };
  for (const bad of [400, 503, "refused:404:model"]) {
    const { result, last, reviewed } = await run({ A: bad, B: "ok" });
    assert.equal(result, "ok");
    assert.deepEqual(last.jobs.map(j => j.status), ["failed", "done"]);
    assert.match(reviewed, /HTTP (400|503|404)/);
  }
  assert.equal((await run({ A: 400, B: 400 })).result, 400);
});
