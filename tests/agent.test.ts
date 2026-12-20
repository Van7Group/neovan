import { test } from "node:test";
import assert from "node:assert/strict";
import { runAgent } from "../src/app/agent.ts";

async function scenario(replies: unknown[], build = true, refuse = "") {
  const history = [{ role: "system" as const, content: "test" }];
  const calls: string[] = [];
  let text = "";
  let file = "first line";
  await runAgent({
    history, build, ru: false, stopped: () => false,
    display: v => { text = v; },
    request: async emit => {
      const value = replies.shift();
      emit(typeof value === "string" ? value : JSON.stringify(value));
      return "ok";
    },
    approve: async p => { calls.push("approve " + p.kind); return p.kind !== refuse; },
    perform: async a => {
      calls.push(a.tool);
      if (a.tool === "write") {
        assert.equal(a.before, file);
        file = a.content;
      }
      return a.tool === "run" ? "exit code: 0" : file;
    },
  });
  return { calls, text, history, file };
}
const edit = { tool: "edit", path: "test.txt", find: "first", replace: "new" };
const read = { tool: "read", path: "test.txt" };
const run = { tool: "run", command: "git status" };

test("project agent reads, previews, edits and runs with individual approvals", async () => {
  const result = await scenario([read, edit, run, "Done"]);
  assert.deepEqual(result.calls, ["read", "approve share", "read", "approve write", "write", "approve run", "run", "approve share"]);
  assert.equal(result.file, "new line");
  assert.match(result.text, /Done/);
  assert.match(JSON.stringify(result.history), /exit code: 0/);
});
test("declining a preview stops without sending data or executing the action", async () => {
  assert.deepEqual((await scenario([run], true, "run")).calls, ["approve run"]);
  assert.equal((await scenario([edit], true, "write")).file, "first line");
  assert.equal((await scenario([read], true, "share")).history.length, 1);
});
test("read-only modes do not allow commands or changes", async () => {
  for (const action of [edit, run]) assert.deepEqual((await scenario([action], false)).calls, []);
});
test("plain text examples and malformed requests never invoke tools", async () => {
  for (const text of ["Example " + JSON.stringify(run), { tool: "run", command: 12 }, {tool:"delete",path:"a"}]) {
    assert.deepEqual((await scenario([text])).calls, []);
  }
});
test("ambiguous edits fail closed and repeated calls terminate", async () => {
  assert.deepEqual((await scenario([{...edit, find:"i"}])).calls, ["read"]);
  assert.match((await scenario(Array(17).fill(read))).text, /16-step/);
});
