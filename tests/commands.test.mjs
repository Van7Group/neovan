import { test } from "node:test";
import assert from "node:assert/strict";
import { completion, complete, expand, loadCommands, matchFiles } from "../src/app/commands.ts";
import { parseSecrets } from "../src/app/mcp.ts";

test("a command picks the mode and never reaches the engine with its slash", () => {
  assert.equal(expand("fix the bug"), undefined);
  assert.equal(expand("/unknown thing"), undefined);
  assert.equal(expand("/plans for today"), undefined);
  assert.equal(expand("see /plan"), undefined);
  const plan = expand("/plan add login\nwith tests");
  assert.equal(plan.mode, "plan");
  assert.equal(plan.title, "add login\nwith tests");
  assert.ok(plan.text.endsWith("add login\nwith tests"));
  assert.deepEqual(expand("/team port it"), { mode: "team", text: "port it", title: "port it" });
  for (const text of ["/plan", "/team", "/review", "/init", "/review only src"]) {
    const made = expand(text);
    assert.ok(made.text.trim());
    assert.doesNotMatch(made.text, /^\//);
  }
  assert.match(expand("/review only src").text, /only src$/);
  // These act on the app, so they are not messages.
  assert.equal(expand("/new"), undefined);
  assert.equal(expand("/undo"), undefined);
});

test("typing @ or / opens the right list at the caret", () => {
  assert.deepEqual(completion("/", 1), { kind: "command", query: "", from: 0, to: 1 });
  assert.deepEqual(completion("/re", 3), { kind: "command", query: "re", from: 0, to: 3 });
  assert.equal(completion("/plan x", 7), undefined);
  assert.equal(completion("a /re", 5), undefined);
  assert.deepEqual(completion("see @src/a now", 10), { kind: "file", query: "src/a", from: 4, to: 10 });
  assert.deepEqual(completion("see @src/app now", 8), { kind: "file", query: "src", from: 4, to: 12 });
  assert.equal(completion("mail me@example.com", 19), undefined);
  assert.equal(completion("plain", 5), undefined);
});

test("a picked file replaces what was typed and quotes a path with spaces", () => {
  const text = "see @src/a now", at = completion(text, 10);
  assert.deepEqual(complete(text, at, "src/app.ts"), { text: "see @src/app.ts now", caret: 16 });
  assert.deepEqual(complete("@re", completion("@re", 3), "my docs/read me.md"),
    { text: '@"my docs/read me.md" ', caret: 22 });
  assert.deepEqual(complete("/pl", completion("/pl", 3), "plan"), { text: "/plan ", caret: 6 });
});

test("files are ranked by name first and the list stays short", () => {
  const files = ["app/readme/x.ts", "docs/my-app.md", "src/App.tsx", "src/b.ts"];
  assert.deepEqual(matchFiles(files, "app"), ["src/App.tsx", "docs/my-app.md", "app/readme/x.ts"]);
  assert.deepEqual(matchFiles(files, "SRC/b"), ["src/b.ts"]);
  assert.equal(matchFiles(Array.from({ length: 50 }, (_, i) => i + ".ts"), "").length, 8);
});

test("project files add commands with arguments", async () => {
  const files = {
    ".opencode/commands/deploy.md": '---\r\ndescription: "Ship it"\r\nagent: build\r\n---\r\nDeploy $1 to $2. All: $ARGUMENTS',
    ".opencode/commands/plan.md": "must not replace the built-in one",
    ".claude/commands/Тест.md": "# Прогони тесты\nи почини",
    ".claude/commands/deploy.md": "second copy",
    ".claude/commands/empty.md": "---\ndescription: x\n---\n",
  };
  const custom = await loadCommands(async ({ tool, path }) => {
    if (tool === "read") return files[path];
    const names = Object.keys(files).filter(f => f.startsWith(path + "/")).map(f => f.slice(path.length + 1));
    if (!names.length) throw Error("no folder");
    return [...names, "nested/"].join("\n");
  });
  assert.deepEqual(custom.map(c => [c.name, c.description]), [["deploy", "Ship it"], ["тест", "Прогони тесты"]]);
  assert.equal(expand('/deploy "my app" prod', custom).text, 'Deploy my app to prod. All: "my app" prod');
  assert.equal(expand("/deploy", custom).text, "Deploy  to . All: ");
  assert.equal(expand("/тест только вход", custom).text, "# Прогони тесты\nи почини\n\nтолько вход");
  assert.equal(expand("/deploy x", custom).mode, undefined);
  assert.equal(expand("/other", custom), undefined);
  assert.deepEqual(completion("/те", 3), { kind: "command", query: "те", from: 0, to: 3 });
});

test("server values are read line by line", () => {
  assert.deepEqual(parseSecrets(" A=1 \n\nAuthorization = Bearer x=y\r\n"), { A: "1", Authorization: "Bearer x=y" });
  assert.deepEqual(parseSecrets(""), {});
  for (const bad of ["novalue", "A=", "=x", "A B=1"]) assert.equal(parseSecrets(bad), undefined, bad);
});
