import { test } from "node:test";
import assert from "node:assert/strict";
import { applyUndo, recorder } from "../src/app/undo.ts";

// A tiny disk with the same contract as the native side: writes and removals
// name the content they expect to replace.
function disk(files) {
  const read = async path => {
    if (files[path] === "BINARY") throw Error("Expected UTF-8 text");
    return files[path] ?? null;
  };
  const act = async action => {
    if (action.tool === "read") return read(action.path);
    if ((files[action.path] ?? null) !== action.before) throw Error("File changed since preview");
    if (action.tool === "remove") delete files[action.path];
    else files[action.path] = action.content;
    return "Saved";
  };
  return { files, read, act };
}
async function edit(d, log, path, content) {
  await log.before([path]);
  if (content === null) delete d.files[path]; else d.files[path] = content;
  await log.after([path]);
}

test("undo restores the first version of every file and redo brings the edits back", async () => {
  const d = disk({ "a.txt": "one\r\n", "gone.txt": "bye" });
  const log = recorder(d.read);
  await edit(d, log, "a.txt", "two\r\n");
  await edit(d, log, "A.txt".toLowerCase(), "three\r\n");
  await edit(d, log, "new.txt", "created");
  await edit(d, log, "gone.txt", null);
  const files = log.files();
  assert.equal(files.length, 3);
  assert.deepEqual(await applyUndo(files, d.act), { ok: true });
  assert.deepEqual(d.files, { "a.txt": "one\r\n", "gone.txt": "bye" });
  assert.deepEqual(await applyUndo(files, d.act, true), { ok: true });
  assert.deepEqual(d.files, { "a.txt": "three\r\n", "new.txt": "created" });
});
test("a file changed after the agent blocks the whole undo and nothing is touched", async () => {
  const d = disk({ "a.txt": "1", "b.txt": "1" });
  const log = recorder(d.read);
  await edit(d, log, "a.txt", "2");
  await edit(d, log, "b.txt", "2");
  d.files["b.txt"] = "mine";
  assert.deepEqual(await applyUndo(log.files(), d.act), { ok: false, conflicts: ["b.txt"] });
  assert.deepEqual(d.files, { "a.txt": "2", "b.txt": "mine" });
});
test("a file changed by someone else between two agent edits is never undone", async () => {
  const d = disk({ "a.txt": "1", "b.txt": "1" });
  const log = recorder(d.read);
  await edit(d, log, "a.txt", "2");
  d.files["a.txt"] = "mine";
  await edit(d, log, "a.txt", "mine plus agent");
  await edit(d, log, "b.txt", "2");
  assert.equal(log.files().find(f => f.path === "a.txt").blocked, true);
  assert.deepEqual(await applyUndo(log.files(), d.act), { ok: true });
  assert.deepEqual(d.files, { "a.txt": "mine plus agent", "b.txt": "1" });
});
test("unreadable files are kept as blocked, untouched ones are not listed", async () => {
  const d = disk({ "pic.png": "BINARY", "same.txt": "1" });
  const log = recorder(d.read);
  await edit(d, log, "pic.png", "BINARY");
  await edit(d, log, "same.txt", "1");
  assert.deepEqual(log.files().map(f => [f.path, f.blocked]), [["pic.png", true]]);
});
test("a stopped edit is settled from the disk, and a resumed run keeps the first version", async () => {
  const d = disk({ "a.txt": "1" });
  const log = recorder(d.read);
  await log.before(["a.txt"]);
  d.files["a.txt"] = "2";
  await log.settle();
  assert.equal(log.files()[0].after, "2");
  const next = recorder(d.read, log.files());
  await edit(d, next, "a.txt", "3");
  assert.deepEqual(next.files(), [{ path: "a.txt", before: "1", after: "3" }]);
});
test("a failure halfway puts the already restored files back", async () => {
  const d = disk({ "a.txt": "1", "b.txt": "1" });
  const log = recorder(d.read);
  await edit(d, log, "a.txt", "2");
  await edit(d, log, "b.txt", "2");
  const act = async a => { if (a.tool === "write" && a.path === "b.txt") throw Error("Read only"); return d.act(a); };
  const result = await applyUndo(log.files(), act);
  assert.equal(result.ok, false);
  assert.match(result.error, /Read only/);
  assert.deepEqual(d.files, { "a.txt": "2", "b.txt": "2" });
});
