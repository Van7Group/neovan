import { test } from "node:test";
import assert from "node:assert/strict";
import { automatic } from "../src/app/access.ts";

const actions = [{kind:"read"}, {kind:"write"}, {kind:"run"}, {kind:"share", source:"file"}, {kind:"share", source:"command"}];
test("Build grants distinguish file access from shell commands and output", () => {
  const check = mode => actions.map(action => automatic(mode, "Build", action));
  assert.deepEqual(check("prompt"), [false,false,false,false,false]);
  assert.deepEqual(check("edits"), [true,true,false,true,false]);
  assert.deepEqual(check("autoaccept"), [true,true,true,true,true]);
  assert.equal(automatic("edits", "Build", {kind:"share"}), false);
  assert.equal(automatic("autoaccept", "Build", {kind:"unknown"}), false);
});
test("Build grants do not extend to other agents", () => {
  for (const agent of ["Plan", "Explore"]) {
    for (const action of actions) assert.equal(automatic("autoaccept", agent, action), false);
  }
});
