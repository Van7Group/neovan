import { test } from "node:test";
import assert from "node:assert/strict";
import { nextItem } from "../src/components/ui/menuKeys.ts";
import { colorNames, iconNames } from "../src/components/ui/iconNames.ts";
import { chatMarkdown, exportName } from "../src/app/exportChat.ts";
import { raiseQueued, readyQueues } from "../src/app/sessions.ts";

test("arrows go round a menu, Home and End are left to a field", () => {
  assert.deepEqual([nextItem("ArrowDown", -1, 3), nextItem("ArrowDown", 2, 3), nextItem("ArrowUp", 0, 3), nextItem("ArrowUp", -1, 3)], [0, 0, 2, 2]);
  assert.deepEqual([nextItem("Home", 2, 3), nextItem("End", 0, 3), nextItem("Home", 2, 3, true), nextItem("a", 0, 3), nextItem("ArrowDown", 0, 0)], [0, 2, undefined, undefined, undefined]);
});

test("every icon and colour has a name in every language", () => {
  for (const lang of ["en", "ru", "uk", "ro"] as const) {
    assert.equal(new Set(iconNames(lang)).size, 30, lang);
    assert.equal(new Set(colorNames(lang)).size, 9, lang);
  }
});

test("a chat becomes a readable file with a name Windows accepts", () => {
  const text = chatMarkdown("My  chat", [
    { type: "user", text: "fix it", files: ["a.txt"], images: ["data:secret"], quotes: [{ id: "1", source: "Agent", text: "one\ntwo", comment: "why" }] },
    { type: "assistant", text: "done", by: "Groq / x", changes: [{ path: "src/a.ts", added: 2, removed: 1, lines: ["+x"] }] },
  ], { you: "You", agent: "NeoVan", files: "Files", pictures: "Pictures", changed: "Changed", check: "Check" });
  assert.equal(text, "# My chat\n\n## You\n\n> Agent\n> one\n> two\n\nwhy\n\nfix it\n\nFiles: a.txt\n\nPictures: 1\n\n## Groq / x\n\ndone\n\nChanged:\n\n- `src/a.ts` +2 -1\n");
  const at = new Date("2026-12-26T10:00:00Z");
  assert.equal(exportName('a/b: "c"?', at), "a b c 2026-12-26.md");
  assert.equal(exportName("...", at), "chat 2026-12-26.md");
});

test("waiting messages of every idle chat go out, and can change places", () => {
  const queued = { a: [1], b: [1, 2], c: [], d: [1] };
  assert.deepEqual(readyQueues(queued, sid => sid === "a", "d"), ["d", "b"]);
  assert.deepEqual(raiseQueued(queued, "b", 1).b, [2, 1]);
  assert.equal(raiseQueued(queued, "b", 0), queued);
  assert.equal(raiseQueued(queued, "x", 1), queued);
});
