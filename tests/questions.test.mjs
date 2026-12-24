import assert from "node:assert/strict";
import { test } from "node:test";
import { readQuestions, reply, summary } from "../src/app/questions.ts";

// As opencode 2.6.6 sends it.
const schema = { type: "object", required: [], properties: {
  q0: { type: "string", title: "Color", description: "Which color?", oneOf: [{ const: "Red", title: "Red", description: "r" }, { const: "Blue", title: "Blue" }] },
  q0_custom: { type: "string", title: "Color (other)", description: "Type your own answer" },
  q1: { type: "array", title: "Size", description: "Sizes?", items: { anyOf: [{ const: "S", title: "S" }, { const: "M", title: "M" }] } },
} };

test("a form of the engine becomes questions", () => {
  assert.deepEqual(readQuestions(schema), [
    { id: "q0", title: "Color", text: "Which color?", many: false, own: true, options: [{ value: "Red", label: "Red", about: "r" }, { value: "Blue", label: "Blue", about: "" }] },
    { id: "q1", title: "Size", text: "Sizes?", many: true, own: false, options: [{ value: "S", label: "S", about: "" }, { value: "M", label: "M", about: "" }] },
  ]);
});

test("a form with unknown fields is not shown", () => {
  for (const bad of [undefined, {}, { properties: {} }, { properties: { age: { type: "number" } } }, { properties: { q0: { type: "string", oneOf: [{ const: 1 }] } } }])
    assert.equal(readQuestions(bad), undefined);
});

test("answers go back under the names of the form", () => {
  const questions = readQuestions(schema);
  assert.deepEqual(reply(questions, { q0: { picked: ["Red"], own: " " }, q1: { picked: ["S", "M"], own: "" } }), { q0: "Red", q1: ["S", "M"] });
  // An answer in the user's own words replaces a single choice.
  assert.deepEqual(reply(questions, { q0: { picked: ["Red"], own: " Green " } }), { q0_custom: "Green" });
  assert.deepEqual(reply(questions, {}), {});
  assert.equal(summary(questions, { q0_custom: "Green", q1: ["S", "M"] }), "**Which color?** Green\n\n**Sizes?** S, M\n\n");
  assert.equal(summary(questions, {}), "");
});
