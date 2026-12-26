import { test } from "node:test";
import assert from "node:assert/strict";
import { automatic, chatGrant, onlyLooks, sensitive } from "../src/app/access.ts";

const actions = [{kind:"read",label:"read: src/a.ts",text:"{}"}, {kind:"write",label:"src/a.ts"}, {kind:"run",label:"C:/demo"},
  {kind:"share", source:"file", label:"a.ts"}, {kind:"share", source:"command", label:"git status"}];
test("ordinary project reads need no dialog, edits and commands follow the chosen mode", () => {
  const check = mode => actions.map(action => automatic(mode, "Build", action));
  assert.deepEqual(check("prompt"), [true,false,false,true,false]);
  assert.deepEqual(check("edits"), [true,true,false,true,false]);
  assert.deepEqual(check("autoaccept"), [true,true,true,true,true]);
  assert.equal(automatic("autoaccept", "Build", {kind:"unknown",label:""}), false);
});
test("read-only agents never gain edits or commands", () => {
  for (const agent of ["Plan", "Explore"]) {
    assert.deepEqual(actions.map(action => automatic("autoaccept", agent, action)), [true,false,false,true,false]);
  }
});
test("files that usually hold secrets are asked about unless Full Access is on", () => {
  for (const path of [".env", "F:\\\\demo\\\\.env.local", "config/server.pem", "deploy/id_rsa", "C:/x/.ssh/config", "secrets.json"]) {
    const read = {kind:"read", label:"read: " + path, text:JSON.stringify({path})};
    assert.equal(sensitive(read), true, path);
    assert.equal(sensitive({kind:"share", source:"file", label:"search: token", text:"src/a.ts\t1\ttoken\n" + path + "\t3\ttoken=1"}), true, path);
    assert.equal(automatic("prompt","Build",read), false);
    assert.equal(automatic("edits","Build",read), false);
    assert.equal(automatic("autoaccept","Build",read), true);
    assert.equal(automatic("autoaccept","Plan",read), false);
  }
  for (const path of ["src/environment.ts", "docs/keys.md", "app/token.py", "src/envelope.ts"]) {
    assert.equal(sensitive({kind:"read", label:"read: " + path, text:JSON.stringify({path})}), false, path);
  }
});
test("only plainly harmless looking commands skip the question", () => {
  const root = "F:\\demo";
  const run = (text, label = "F:/demo") => onlyLooks({kind:"run", label, text}, root);
  for (const ok of ["Get-ChildItem -Recurse -File | Select-Object FullName", "ls src",
    "Get-Content src/a.ts", "Get-Content \"src/my file.ts\"; Test-Path README.md"]) assert.equal(run(ok), true, ok);
  for (const bad of ["node check.mjs", "npm test", "Remove-Item a", "ls; Remove-Item a", "ls > out.txt", "ls | Set-Content a", "Get-Content ../a", "Get-Content C:/x", "ls C:\\",
    "Get-Content /etc/x", "Get-Content \\\\server\\share", "Get-Content .env", "Get-Content *", "ls $(rm a)", "ls & calc", "ls\nRemove-Item a", "ls | % { rm $_ }", "Get-ChildItem Env:",
    // Git starts programs named in the settings of the repository, even to show the status.
    "git status", "git status --short", "git diff --stat", "git log --oneline -5", "git diff --output=a", "git log --output a", "git push", "git -c core.pager=x log", "lsof", "catalog x", "Get-Content id_rsa", "ls ~", ""]) assert.equal(run(bad), false, bad);
  assert.equal(run("ls", "C:/Users"), false);
  assert.equal(run("ls", "PowerShell"), true);
  assert.equal(onlyLooks({kind:"write", label:root, text:"ls"}, root), false);
  assert.equal(automatic("prompt", "Build", {kind:"run", label:root, text:"ls"}, root), true);
  assert.equal(automatic("prompt", "Plan", {kind:"run", label:root, text:"ls"}, root), false);
});

test("web and server tools ask unless access is full, and a chat grant stays narrow", () => {
  const web = { kind: "web", label: "tauri release", text: "" }, tool = { kind: "mcp", label: "demo_echo", text: "" };
  for (const action of [web, tool]) {
    assert.equal(automatic("prompt", "Build", action), false);
    assert.equal(automatic("edits", "Build", action), false);
    assert.equal(automatic("autoaccept", "Plan", action), false);
    assert.equal(automatic("autoaccept", "Build", action), true);
  }
  assert.equal(chatGrant(web), "web");
  assert.equal(chatGrant({ ...web, label: "https://example.com/a" }), "web");
  assert.equal(chatGrant(tool), "mcp:demo_echo");
  for (const label of ["http://localhost:3000", "http://127.0.0.1/", "https://192.168.1.1/", "http://10.0.0.5", "http://172.20.1.1", "http://169.254.169.254/x", "http://[::1]/", "http://2130706433/", "http://nas.local", "http://router/"]) {
    assert.equal(chatGrant({ ...web, label }), undefined, label);
  }
  assert.equal(chatGrant({ kind: "run", label: "x", text: "" }), undefined);
});

test("a page asks first, and the grant covers one address or the project's own pages", () => {
  const page = label => ({ kind: "site", label, text: label });
  for (const mode of ["prompt", "edits"]) assert.equal(automatic(mode, "Build", page("index.html")), false);
  assert.equal(automatic("autoaccept", "Build", page("index.html")), true);
  assert.equal(chatGrant(page("a/index.html")), "site:files");
  assert.equal(chatGrant(page("http://localhost:5173/a")), "site:http://localhost:5173");
  assert.equal(chatGrant(page("localhost:5173")), "site:http://localhost:5173");
  assert.notEqual(chatGrant(page("http://localhost:3000")), chatGrant(page("http://localhost:5173")));
  assert.equal(chatGrant(page("https://")), undefined);
});
