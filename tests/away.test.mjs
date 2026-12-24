import assert from "node:assert/strict";
import test from "node:test";
import { awayReply, readAway } from "../src/app/away.ts";

const root = "ssh://web/srv/app";
const lines = (...events) => events.map((e, i) => JSON.stringify({ at: 1000 + i * 1000, ...e })).join("\n") + "\n";
const until = u => "until " + u;

test("the reply of a task on the server is built from its records", () => {
  const reply = awayReply(root, until);
  let state = reply.add(lines({ model: "opencode/a" }, { text: "Start." }, { cut: "limit", until: 9e6 }, { text: "\n\n" }, { limit: 9e6 }));
  assert.equal(state.wait, 9e6);
  assert.deepEqual([...state.limits], [["opencode/a", 9e6]]);
  state = reply.add(lines({ model: "opencode/b" }, { step: "1", kind: "execute", name: "shell", target: "ls" }));
  assert.equal(state.wait, undefined);
  assert.equal(state.model, "opencode/b");
  assert.deepEqual(state.step, { kind: "run", text: "ls", id: "1" });
  state = reply.add(lines({ finished: "1", ok: true, name: "ls" }, { finished: "2", ok: false, name: "x" }, { finished: "3", ok: false }, { text: "Done." }, { end: "ok" }));
  assert.equal(state.text, "Start.\n\n✓ ls\n✗ x\nDone.");
  assert.equal(state.end, "ok");
  assert.equal(state.step, undefined);
  assert.equal(state.journal.lines.at(-1).kind, "ok");
  assert.ok(state.journal.lines.some(l => l.kind === "run" && l.text === "ls"));
});

test("edits on the server can be undone from their exact copies", () => {
  const reply = awayReply(root, until);
  const edit = (path, before, after) => ({ finished: path + after, ok: true, name: path, files: [{ path, before, after }] });
  const { files, changes } = reply.add(lines(edit("a.txt", "1\r\n", "2\r\n"), edit("a.txt", "2\r\n", "3\r\n"), edit("new.txt", null, "x"), edit("empty.txt", "", "y"),
    edit("big.txt", false, "x"), edit("other.txt", "1", "2"), edit("other.txt", "changed by hand", "3"), edit("same.txt", "1", "1")));
  assert.deepEqual(files.find(f => f.path === "a.txt"), { path: "a.txt", before: "1\r\n", after: "3\r\n" });
  assert.deepEqual(files.find(f => f.path === "new.txt"), { path: "new.txt", before: null, after: "x" });
  assert.equal(files.find(f => f.path === "empty.txt").before, "");
  assert.deepEqual(files.filter(f => f.blocked).map(f => f.path), ["big.txt", "other.txt"]);
  assert.ok(!files.some(f => f.path === "same.txt"));
  assert.ok(changes.some(c => c.path === "a.txt" && c.added === 1));
});

test("reading from the start again gives the same reply, broken lines are skipped", () => {
  const all = lines({ text: "a" }, { model: "m" }, { text: "b" });
  const one = awayReply(root, until).add(all + "{broken\nnull\n"), two = awayReply(root, until);
  for (const line of all.split("\n")) two.add(line + "\n");
  assert.deepEqual(one, two.state);
});

test("only a task of a server project is followed after a start of the app", () => {
  const away = { run: "r", root, at: 1, hours: 3, model: "opencode/a" };
  assert.deepEqual(readAway(away), away);
  for (const bad of [undefined, null, {}, { ...away, root: "D:\\x" }, { ...away, run: 1 }]) assert.equal(readAway(bad), undefined);
});
