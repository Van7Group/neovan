import { test } from "node:test";
import assert from "node:assert/strict";
import { recordTurn } from "../src/app/profileUsage.ts";
test("ACP counts only explicit 429s and keeps cancellation separate", () => {
  let stats;
  for (const result of ["ok", "localError", "cancelled", 429]) stats = recordTurn(stats, result, "test", 100);
  assert.deepEqual(stats, {sent:4, completed:1, limited:1, stopped:1, failed:1, last:"limited", model:"test", at:100});
});
