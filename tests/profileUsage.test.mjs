import { test } from "node:test";
import assert from "node:assert/strict";
import { recordTurn } from "../src/app/profileUsage.ts";
test("ACP counts only explicit 429s and keeps cancellation separate", () => {
  let stats;
  assert.equal(recordTurn(undefined, {name:"m",until:5,free:true}, "test", 1).last, "limited");
  for (const result of ["ok", "localError", "cancelled", 429]) stats = recordTurn(stats, result, "test", 100);
  assert.deepEqual(stats, {sent:4, completed:1, limited:1, stopped:1, failed:1, last:"limited", model:"test", at:100});
});

test("activity combines profiles without double counting 429s", async () => {
  const {totalUsage} = await import("../src/app/profileUsage.ts");
  const rows = {0:recordTurn(undefined,"ok","demo",1),2:recordTurn(undefined,429,"demo",2)};
  assert.deepEqual(totalUsage(rows),{sent:2,completed:1,stopped:0,failed:0,limited:1});
});
