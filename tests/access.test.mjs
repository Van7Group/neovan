import { test } from "node:test";
import assert from "node:assert/strict";
import { automatic, onlyLooks, sensitive } from "../src/app/access.ts";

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
  for (const ok of ["Get-ChildItem -Recurse -File | Select-Object FullName", "ls src", "git status --short", "git diff --stat", "git log --oneline -5",
    "Get-Content src/a.ts", "Get-Content \"src/my file.ts\"; Test-Path README.md"]) assert.equal(run(ok), true, ok);
  for (const bad of ["node check.mjs", "npm test", "Remove-Item a", "ls; Remove-Item a", "ls > out.txt", "ls | Set-Content a", "Get-Content ../a", "Get-Content C:/x", "ls C:\\",
    "Get-Content /etc/x", "Get-Content \\\\server\\share", "Get-Content .env", "Get-Content *", "ls $(rm a)", "ls & calc", "ls\nRemove-Item a", "ls | % { rm $_ }", "Get-ChildItem Env:",
    "git diff --output=a", "git log --output a", "git push", "git -c core.pager=x log", "lsof", "catalog x", "Get-Content id_rsa", "ls ~", ""]) assert.equal(run(bad), false, bad);
  assert.equal(run("ls", "C:/Users"), false);
  assert.equal(run("ls", "PowerShell"), true);
  assert.equal(onlyLooks({kind:"write", label:root, text:"ls"}, root), false);
  assert.equal(automatic("prompt", "Build", {kind:"run", label:root, text:"ls"}, root), true);
  assert.equal(automatic("prompt", "Plan", {kind:"run", label:root, text:"ls"}, root), false);
});
