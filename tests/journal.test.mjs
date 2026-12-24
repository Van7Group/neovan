import assert from "node:assert/strict";
import { test } from "node:test";
import { ending, readJournal, recorder, rows, totals } from "../src/app/journal.ts";

test("the journal shows how long every part of a reply took", () => {
  let now = 1000;
  const saved = [], log = recorder(all => saved.push(structuredClone(all)), () => now);
  log.note("route", "Muse, profile 1");
  now = 4000; log.phase("read", "a.ts");
  log.phase("read", "a.ts");
  now = 5000; log.phase("model");
  now = 9000; const back = log.waitUser("npm test");
  now = 19000; back();
  now = 20000; log.phase("limit", "17:15");
  now = 80000; log.end("stalled", "");
  const all = saved.at(-1);
  assert.deepEqual(rows(all).map(r => [r.kind, r.text, r.at, r.took]), [
    ["model", "", 0, 3000], ["route", "Muse, profile 1", 0, 0], ["read", "a.ts", 3000, 1000], ["model", "", 4000, 4000],
    ["you", "npm test", 8000, 10000], ["model", "", 18000, 1000], ["limit", "17:15", 19000, 60000], ["stalled", "", 79000, 0]]);
  assert.deepEqual(totals(all), { all: 79000, model: 8000, you: 10000, limit: 60000 });
  log.phase("read", "late");
  assert.equal(saved.at(-1).lines.length, all.lines.length);
});

test("nested waits return to what was going on, long texts and logs are cut", () => {
  let now = 0;
  const saved = [], log = recorder(all => saved.push(structuredClone(all)), () => now);
  log.phase("run", "x".repeat(900));
  const back = log.waitUser("one");
  log.phase("edit", "b.ts");
  back();
  for (let i = 0; i < 3000; i++) { now += 10; log.phase("read", "f" + i); }
  now += 10; log.end("ok", "");
  const all = saved.at(-1);
  assert.equal(all.lines[1].text.length, 200);
  assert.ok(rows(all).some(r => r.kind === "edit"));
  assert.ok(all.lines.length <= 2001);
  assert.equal(all.lines.at(-1).kind, "ok");
  assert.equal(totals(all).all, 30010);
});

test("actions running at the same time get one line each", () => {
  let now = 0;
  const saved = [], log = recorder(all => saved.push(structuredClone(all)), () => now);
  log.phase("fetch", "", "1");
  log.phase("fetch", "one", "1");
  now = 1000; log.phase("fetch", "two", "2");
  now = 2000; log.phase("fetch", "three", "3");
  // The third ends first, then the second: the ones still running are not new actions.
  now = 3000; log.phase("fetch", "two", "2");
  now = 4000; log.phase("fetch", "one", "1");
  now = 6000; log.phase("busy");
  now = 7000; log.phase("fetch", "one", "1");
  now = 8000; log.phase("fetch", "one", "4");
  now = 9000; log.end("ok", "");
  assert.deepEqual(rows(saved.at(-1)).map(r => [r.kind, r.text, r.took]), [["model", "", 0], ["fetch", "one", 1000], ["fetch", "two", 1000],
    ["fetch", "three", 4000], ["busy", "", 1000], ["fetch", "one", 1000], ["fetch", "one", 1000], ["ok", "", 0]]);
});

test("outcomes get a plain ending and damaged records are not shown", () => {
  assert.equal(ending("ok"), "ok");
  assert.equal(ending("cancelled"), "stopped");
  assert.equal(ending({ name: "m", until: 1 }), "limited");
  assert.equal(ending(429), "limited");
  assert.equal(ending("stalled"), "stalled");
  assert.equal(ending(503), "failed");
  assert.equal(readJournal({ lines: [{ at: "x" }] }), undefined);
  assert.equal(readJournal(undefined), undefined);
});
