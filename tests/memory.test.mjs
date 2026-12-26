import assert from "node:assert/strict";
import { test } from "node:test";
import { forgotten, memoryText, readMemory } from "../src/app/memory.ts";

const disk = files => async path => files[path] ?? null;

test("the agent gets the state and the last ten lines of the journal", async () => {
  const lines = Array.from({ length: 14 }, (_, i) => "- line " + (i + 1));
  const memory = await readMemory(disk({ "STATE.md": "where we are\n", "logs/session-journal.md": lines.join("\n") + "\n\n" }));
  const text = memoryText(memory, true);
  assert.match(text, /where we are/);
  assert.match(text, /- line 5\n[\s\S]*- line 14/);
  assert.doesNotMatch(text, /- line 4\n/);
  assert.match(text, /update STATE\.md/);
  assert.doesNotMatch(memoryText(memory, false), /update STATE\.md/);
  assert.ok(memoryText(await readMemory(disk({ "STATE.md": "x".repeat(50_000) })), true).length < 14_000);
});

test("the start of the state and the end of the journal are asked for", async () => {
  const asked = [];
  await readMemory(async (path, end) => { asked.push([path, end]); return null; });
  assert.ok(asked.some(([path, end]) => path === "STATE.md" && !end));
  assert.ok(asked.some(([path, end]) => path.includes("journal") && end));
});

test("projects without notes stay as they are, a broken file is skipped", async () => {
  assert.equal(memoryText(await readMemory(disk({})), true), "");
  const memory = await readMemory(async path => { if (path === "STATE.md") throw "Expected UTF-8 text"; return "- one"; });
  assert.match(memoryText(memory, true), /- one/);
  assert.doesNotMatch(memoryText(memory, true), /update STATE\.md/);
});

test("work without a word in the notes is noticed", async () => {
  const before = await readMemory(disk({ "STATE.md": "a", "logs/session-journal.md": "b" }));
  assert.equal(forgotten(before, before), true);
  assert.equal(forgotten(before, await readMemory(disk({ "STATE.md": "a", "logs/session-journal.md": "b\nc" }))), false);
  assert.equal(forgotten({}, {}), false);
});
