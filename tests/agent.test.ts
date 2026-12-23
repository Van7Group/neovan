import { test } from "node:test";
import assert from "node:assert/strict";
import { projectRules, runAgent } from "../src/app/agent.ts";

async function scenario(replies: unknown[], build = true, refuse = "", lang: "en" | "ru" | "uk" | "ro" = "en") {
  const history = [{ role: "system" as const, content: "test" }];
  const calls: string[] = [];
  let text = "";
  let file = "first line";
  await runAgent({
    history, build, lang, stopped: () => false,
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
test("a limit pause waits and retries the same step, bounded retries return the pause", async () => {
  const pause = { name: "m", until: Date.now() + 1000, estimated: false, free: true, clientHint: false };
  let calls = 0, waits = 0, text = "";
  const base = {
    history: [{ role: "system" as const, content: "t" }], build: true, lang: "en" as const,
    stopped: () => false, display: (v: string) => { text = v; },
    approve: async () => true, perform: async () => null,
  };
  const outcome = await runAgent({
    ...base,
    wait: async o => { waits++; assert.equal(o, pause); return true; },
    request: async emit => { calls++; if (calls < 3) return pause; emit("Done"); return "ok"; },
  });
  assert.equal(outcome, "ok");
  assert.equal(calls, 3);
  assert.equal(waits, 2);
  assert.match(text, /Done/);
  let calls2 = 0;
  const exhausted = await runAgent({
    ...base, display: () => {},
    wait: async () => true,
    request: async () => { calls2++; return pause; },
  });
  assert.equal(exhausted, pause);
  assert.equal(calls2, 25);
});
test("a failed tool call goes back to the model and the work continues", async () => {
  const result = await scenario([{ ...edit, find: "i" }, edit, "Done"]);
  assert.equal(result.file, "new line");
  assert.match(result.text, /Done/);
  assert.match(JSON.stringify(result.history), /Expected one exact match/);
});
test("a model that keeps failing stops after five errors in a row", async () => {
  const result = await scenario(Array(20).fill({ ...edit, find: "i" }));
  assert.equal(result.calls.length, 5);
  assert.match(result.text, /5 errors/);
});
test("long work is not cut at 16 steps but still ends", async () => {
  assert.match((await scenario([...Array(30).fill(read), "Done"])).text, /Done/);
  assert.match((await scenario(Array(90).fill(read))).text, /60-step/);
});
test("a call wrapped in prose is asked for again, once, and never executed as is", async () => {
  const wrapped = "I will read it.\n" + JSON.stringify(read);
  const good = await scenario([wrapped, read, "Done"]);
  assert.deepEqual(good.calls, ["read", "approve share"]);
  assert.match(good.text, /Done/);
  const stubborn = await scenario([wrapped, wrapped, "never reached"]);
  assert.deepEqual(stubborn.calls, []);
  assert.match(stubborn.text, /I will read it/);
});
test("read-only work continues after a refused change", async () => {
  const result = await scenario([edit, "Here is the plan"], false);
  assert.deepEqual(result.calls, []);
  assert.match(result.text, /Here is the plan/);
});
test("the project can be searched like it can be read", async () => {
  const result = await scenario([{ tool: "search", path: ".", query: "first" }, "Done"], false);
  assert.deepEqual(result.calls, ["search", "approve share"]);
});
test("service messages follow the interface language, not English, for uk and ro", async () => {
  assert.match((await scenario(Array(90).fill(read), true, "", "uk")).text, /60 кроків/);
  assert.match((await scenario(Array(90).fill(read), true, "", "ro")).text, /60 de pași/);
  assert.match((await scenario(Array(20).fill({ ...edit, find: "i" }), true, "", "uk")).text, /помилок/);
});

test("project rules come from AGENTS.md, else CLAUDE.md", async () => {
  const files: Record<string, string> = { "AGENTS.md": "use tabs", "CLAUDE.md": "use spaces" };
  const read = async (path: string) => {
    if (!(path in files)) throw Error("missing");
    return files[path];
  };
  assert.match(await projectRules(read), /AGENTS\.md[\s\S]*use tabs/);
  assert.doesNotMatch(await projectRules(read), /use spaces/);
  delete files["AGENTS.md"];
  assert.match(await projectRules(read), /CLAUDE\.md[\s\S]*use spaces/);
  files["CLAUDE.md"] = "x".repeat(100_000);
  assert.ok((await projectRules(read)).length < 33_000);
  delete files["CLAUDE.md"];
  assert.equal(await projectRules(read), "");
});
