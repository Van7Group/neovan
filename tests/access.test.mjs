import { test } from "node:test";
import assert from "node:assert/strict";
import { automatic, sensitive } from "../src/app/access.ts";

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
    assert.equal(automatic("prompt","Build",read), false);
    assert.equal(automatic("edits","Build",read), false);
    assert.equal(automatic("autoaccept","Build",read), true);
    assert.equal(automatic("autoaccept","Plan",read), false);
  }
  for (const path of ["src/environment.ts", "docs/keys.md", "app/token.py", "src/envelope.ts"]) {
    assert.equal(sensitive({kind:"read", label:"read: " + path, text:JSON.stringify({path})}), false, path);
  }
});
