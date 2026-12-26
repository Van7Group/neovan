import assert from "node:assert/strict";
import { test } from "node:test";
import { reviewPrompt } from "../src/app/review.ts";
import { reviewerFor } from "../src/app/ratings.ts";

const model = (id, more = {}) => ({ id, value: "acp:" + id, ready: 1, free: true, ...more });
const scores = { "deepseek-v4-1-flash-1214": 38, "muse-ember-1-1": 37, "muse-ember-1-0": 36, "hy4-flash": 22 };

test("the best free model of another family checks the work", () => {
  const all = [model("opencode/muse-ember-1.1-free"), model("opencode/muse-ember-1.0-free"), model("opencode/hy4-flash-free")];
  assert.equal(reviewerFor(all, all[0], scores).id, "opencode/hy4-flash-free");
  assert.equal(reviewerFor(all.slice(0, 2), all[0], scores).id, "opencode/muse-ember-1.0-free");
});

test("a paid or paused model is never taken, and nobody checks themselves", () => {
  const mine = model("a/one");
  assert.equal(reviewerFor([mine], mine, scores), undefined);
  assert.equal(reviewerFor([mine, model("b/two", { free: false })], mine, scores), undefined);
  assert.equal(reviewerFor([mine, model("b/two", { ready: 0 })], mine, scores), undefined);
  assert.equal(reviewerFor([mine, model("b/whisper-1")], mine, scores), undefined);
  // A direct key says nothing about the price, so the model counts as paid.
  assert.equal(reviewerFor([mine, model("b/two", { free: undefined })], mine, scores), undefined);
});

test("the reviewer sees the request and the edits, but only as data", () => {
  const text = reviewPrompt("make it blue", { text: "done", changes: [{ path: "a.css", added: 1, removed: 0, lines: ["+blue"] }] });
  assert.match(text, /make it blue/);
  assert.match(text, /a\.css[\s\S]*\+blue/);
  assert.match(text, /do not change/i);
  const big = reviewPrompt("x", { text: "y", changes: Array.from({ length: 50 }, (_, i) => ({ path: "f" + i, added: 300, removed: 0, lines: Array(300).fill("+" + "z".repeat(400)) })) });
  assert.ok(big.length < 40_000);
  assert.match(big, /f49/);
});
