import assert from "node:assert/strict";
import { test } from "node:test";
import { afterRun, due, edited, KEEP_RUNS, nextRun, oldChats, readTasks, taskAccess } from "../src/app/schedule.ts";

const at = (...parts) => new Date(...parts).getTime();
const task = (when, seen) => ({ id: "a", title: "Check", prompt: "go", projectId: "p", access: "prompt", on: true, when, seen, runs: [] });
// 2026-12-24 is a Thursday.
const daily = seen => task({ kind: "daily", time: "09:00" }, seen);

test("a daily task is due once after its time", () => {
  const seen = at(2026, 11, 24, 8, 0);
  assert.equal(due(daily(seen), at(2026, 11, 24, 8, 59)), undefined);
  assert.equal(due(daily(seen), at(2026, 11, 24, 9, 0)), at(2026, 11, 24, 9, 0));
  assert.equal(due(daily(at(2026, 11, 24, 9, 0)), at(2026, 11, 24, 23, 0)), undefined);
  assert.equal(nextRun(daily(seen), at(2026, 11, 24, 9, 30)), at(2026, 11, 25, 9, 0));
});

test("an edited task stays off and keeps a missed start, unless its time changes", () => {
  const off = { ...daily(5), on: false };
  assert.deepEqual(edited(off, { ...off, title: "New" }, 100), { ...off, title: "New" });
  assert.deepEqual(edited(daily(5), { ...daily(5), prompt: "other" }, 100).seen, 5);
  const moved = edited(off, { ...off, when: { kind: "daily", time: "10:00" } }, 100);
  assert.equal(moved.on, false);
  assert.equal(moved.seen, 100);
  assert.equal(edited({ ...task({ kind: "once", at: 50 }, 50), on: false }, { ...off, when: { kind: "once", at: 900 } }, 100).on, true);
  assert.equal(edited(daily(0), daily(0), 100).seen, 100);
});

test("missed runs become one, and only within a week", () => {
  assert.equal(due(daily(at(2026, 11, 18, 9, 0)), at(2026, 11, 24, 7, 0)), at(2026, 11, 23, 9, 0));
  const weekly = task({ kind: "weekly", time: "10:00", day: 1 }, at(2026, 10, 1));
  assert.equal(due(weekly, at(2026, 11, 24, 12, 0)), at(2026, 11, 21, 10, 0));
  assert.equal(due(task({ kind: "once", at: at(2026, 11, 1, 9, 0) }, at(2026, 10, 1)), at(2026, 11, 24)), undefined);
});

test("weekdays skip Saturday and Sunday", () => {
  const work = task({ kind: "weekdays", time: "09:00" }, at(2026, 11, 25, 9, 0));
  assert.equal(due(work, at(2026, 11, 27, 12, 0)), undefined);
  assert.equal(nextRun(work, at(2026, 11, 25, 9, 0)), at(2026, 11, 28, 9, 0));
});

test("an interval counts from the last run", () => {
  const often = task({ kind: "interval", minutes: 30 }, at(2026, 11, 24, 9, 0));
  assert.equal(due(often, at(2026, 11, 24, 9, 29)), undefined);
  assert.equal(due(often, at(2026, 11, 24, 11, 10)), at(2026, 11, 24, 11, 0));
  assert.equal(nextRun(often, at(2026, 11, 24, 9, 10)), at(2026, 11, 24, 9, 30));
});

test("a paused or manual task never starts by itself", () => {
  const now = at(2026, 11, 30);
  assert.equal(due({ ...daily(at(2026, 11, 1)), on: false }, now), undefined);
  assert.equal(due(task({ kind: "manual" }, at(2026, 11, 1)), now), undefined);
  assert.equal(nextRun(task({ kind: "manual" }, 0), now), undefined);
});

test("a single run switches the task off, a manual start keeps the plan", () => {
  const time = at(2026, 11, 24, 15, 0);
  const once = task({ kind: "once", at: time }, at(2026, 11, 24));
  const done = afterRun(once, { at: time + 5, sid: "s" }, time);
  assert.equal(done.on, false);
  assert.equal(done.seen, time);
  const started = afterRun(daily(7), { at: 9, sid: "s" });
  assert.equal(started.seen, 7);
  assert.equal(started.on, true);
});

test("only old untouched chats of a task are dropped", () => {
  let many = daily(0);
  for (let i = 0; i < KEEP_RUNS + 3; i++) many = afterRun(many, { at: i, sid: "s" + i });
  // s0 got an answer from the user, s1 and s2 did not.
  const blocks = { s0: [1, 2, 3, 4], s1: [1, 2], s2: [1, 2] };
  assert.deepEqual(oldChats(many, sid => blocks[sid]?.length ?? 2), ["s1", "s2"]);
});

test("a task on a server never gets full access", () => {
  assert.equal(taskAccess("autoaccept", "ssh://host/srv/shop"), "edits");
  assert.equal(taskAccess("autoaccept", "D:\\demo"), "autoaccept");
  assert.equal(taskAccess("prompt", "ssh://host/srv/shop"), "prompt");
});

test("saved tasks are checked and broken ones dropped", () => {
  const good = daily(5);
  const raw = JSON.stringify([good, { ...good, id: "b", access: "root" }, { ...good, id: "c", when: { kind: "daily", time: "25:00" } },
    { ...good, id: "d", when: { kind: "interval", minutes: 1 } }, null, { ...good }]);
  assert.deepEqual(readTasks(raw), [good]);
  assert.deepEqual(readTasks("oops"), []);
  assert.deepEqual(readTasks(null), []);
});
