import { test } from "node:test";
import assert from "node:assert/strict";
import { changeLog, diffFile, readChanges, relative } from "../src/app/diff.ts";

test("diff keeps a little context and splits distant edits", () => {
  const lines = Array.from({length:30}, (_, i) => "line " + i);
  const next = [...lines]; next[2] = "changed"; next.splice(25, 1); next.push("new");
  const d = diffFile("a.txt", lines.join("\n") + "\n", next.join("\r\n"));
  assert.deepEqual([d.added, d.removed], [2, 2]);
  assert.ok(d.lines.includes("@") && d.lines.includes("-line 2") && d.lines.includes("+changed") && d.lines.includes("+new"));
  assert.ok(d.lines.length < 25);
  assert.deepEqual(diffFile("n", "", "a\nb").lines, ["+a","+b"]);
  assert.deepEqual([diffFile("s","x\n","x").added, diffFile("s","x\n","x").removed], [0,0]);
  const huge = Array.from({length:3000}, (_, i) => "a" + i).join("\n");
  const big = diffFile("big", huge, huge.replaceAll("a", "b"));
  assert.equal(big.lines.length, 300); assert.equal(big.cut, true); assert.equal(big.added, 3000);
});
test("repeated edits of one file become one change against its first version", () => {
  const log = changeLog("F:\\demo");
  log("F:\\demo\\src\\a.ts", "1", "2");
  log("F:/demo/b.ts", "", "x");
  const result = log("f:/demo/SRC/a.ts", "2", "3");
  assert.deepEqual(result.map(c => c.lines), [["-1","+3"],["+x"]]);
  assert.equal(log("F:/demo/b.ts", "x", "").length, 1);
  assert.equal(relative("F:\\demo", "F:\\demo2\\a"), "F:/demo2/a");
  assert.equal(readChanges([{path:1}]), undefined);
  assert.equal(readChanges(JSON.parse(JSON.stringify(result))).length, 2);
});
