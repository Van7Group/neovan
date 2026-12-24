import assert from "node:assert/strict";
import { test } from "node:test";
import { automatic } from "../src/app/access.ts";
import { tools } from "../src/app/agent.ts";
import { changeLog, relative } from "../src/app/diff.ts";
import { freeModel, hostProfile, place, serverProblem } from "../src/app/remote.ts";
import { recorder } from "../src/app/undo.ts";

const root = "ssh://web/srv/app";

test("a server folder is told apart from a local one", () => {
  assert.deepEqual(place(root), { host: "web", dir: "/srv/app" });
  assert.equal(place("C:\\projects\\app"), undefined);
  assert.equal(place(undefined), undefined);
});

test("paths of a server become relative with exact case", () => {
  assert.equal(relative(root, "/srv/app/src/A.ts"), "src/A.ts");
  assert.equal(relative(root, "/srv/App/src/A.ts"), "/srv/App/src/A.ts");
  assert.equal(relative(root, "/srv/app2/a"), "/srv/app2/a");
  const log = changeLog(root);
  log("/srv/app/a.txt", "1\n", "2\n");
  assert.deepEqual(log("/srv/app/A.txt", "1\n", "3\n").map(c => c.path), ["a.txt", "A.txt"]);
});

test("undo keeps files apart that differ only in case", async () => {
  const disk = { "a.txt": "one", "A.txt": "two" };
  const copies = recorder(async path => disk[path] ?? null, [], undefined, true);
  await copies.before(["a.txt", "A.txt"]);
  disk["A.txt"] = "new";
  await copies.after(["a.txt", "A.txt"]);
  assert.deepEqual(copies.files(), [{ path: "A.txt", before: "two", after: "new" }]);
});

test("commands on a server always ask unless the chat has full access", () => {
  const list = { kind: "run", label: "/srv/app", text: "ls", native: true };
  assert.equal(automatic("prompt", "Build", list, root), false);
  assert.equal(automatic("edits", "Build", list, root), false);
  assert.equal(automatic("autoaccept", "Build", list, root), true);
  assert.equal(automatic("prompt", "Build", { ...list, label: "C:/app" }, "C:\\app"), true);
});

test("the model is told which shell runs its commands", () => {
  assert.match(tools(true, "C:\\app"), /PowerShell/);
  assert.match(tools(true, root), /Linux/);
  assert.doesNotMatch(tools(true, root), /PowerShell/);
});

test("servers use free models and count their limits apart", () => {
  assert.equal(freeModel("opencode/hy4-free"), true);
  assert.equal(freeModel("anthropic/claude"), false);
  const [one, two] = [hostProfile("vps-a"), hostProfile("vps-b")];
  assert.notEqual(one, two);
  for (const n of [one, two]) assert.ok(Number.isInteger(n) && n >= 100 && n <= 255);
});

test("ssh codes have words, other errors stay as they are", () => {
  assert.equal(serverProblem("ssh_login"), "serverLogin");
  assert.equal(serverProblem("ssh_unknown"), "serverLost");
  assert.equal(serverProblem("File changed since preview"), undefined);
});
