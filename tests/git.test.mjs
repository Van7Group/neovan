import assert from "node:assert/strict";
import { test } from "node:test";
import { chosen, lineNote, readGit } from "../src/app/git.ts";
import { diffFile, diffLines } from "../src/app/diff.ts";

const file = (path, state = "changed", secret = false) => ({ path, state, secret });

test("the native list of changes is read", () => {
  const all = { branch: "main", files: [file("a.txt"), file(".env", "new", true)], more: 2 };
  assert.deepEqual(readGit(JSON.stringify(all)), all);
  assert.equal(readGit(null), null);
  assert.throws(() => readGit("{}"));
});

test("a commit takes everything except secrets, conflicts and files the user left out", () => {
  const files = [file("a.txt"), file(".env", "new", true), file("b.txt", "conflict"), file("c.txt", "deleted")];
  assert.deepEqual(chosen(files, {}), ["a.txt", "c.txt"]);
  assert.deepEqual(chosen(files, { "a.txt": false, ".env": true, "b.txt": true, "gone.txt": true }), [".env", "c.txt"]);
});

test("every shown line knows its number in the file", () => {
  const before = Array.from({ length: 20 }, (_, i) => "l" + (i + 1));
  const after = [...before]; after[1] = "new"; after.splice(15, 1);
  const change = diffLines("a.txt", before.join("\n"), after.join("\n"));
  const { at, ...plain } = change;
  assert.deepEqual(plain, diffFile("a.txt", before.join("\n"), after.join("\n")));
  assert.equal(at.length, change.lines.length);
  change.lines.forEach((line, i) => {
    if (line === "@") assert.equal(at[i], 0);
    else assert.equal((line[0] === "-" ? before : after)[at[i] - 1], line.slice(1));
  });
  assert.deepEqual(lineNote(change, change.lines.indexOf("+new")), { source: "a.txt:2", text: "+new" });
  assert.deepEqual(lineNote(change, change.lines.indexOf("-l16")), { source: "a.txt:16", text: "-l16" });
});
