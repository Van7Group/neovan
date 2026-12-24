import assert from "node:assert/strict";
import { test } from "node:test";
import { branchAt } from "../src/app/sessions.ts";

const change = { path: "a", added: 1, removed: 0, lines: ["+a"] };
const blocks = [{ type: "user", text: "one", images: ["data:image/png;base64,AA=="] }, { type: "assistant", text: "first", changes: [change], undo: "u", journal: "j", stale: true },
  { type: "user", text: "two" }, { type: "assistant", text: "second" }];

test("a branch after a reply keeps the talk up to it, without the undo of the original", () => {
  assert.deepEqual(branchAt(blocks, 1), { blocks: [blocks[0], { type: "assistant", text: "first", changes: [change] }], draft: "" });
});
test("a branch from a message puts it back into the message box", () => {
  assert.deepEqual(branchAt(blocks, 2), { blocks: branchAt(blocks, 1).blocks, draft: "two" });
  assert.deepEqual(branchAt(blocks, 0), { blocks: [], draft: "one", images: blocks[0].images });
  assert.equal(branchAt(blocks, 9), undefined);
  assert.deepEqual(branchAt([{ type: "user", text: "do it", files: ["a.md"], attached: "f1" }], 0), { blocks: [], draft: "do it", attached: "f1" });
});
