import { test } from "node:test";
import assert from "node:assert/strict";
import { restoreWorkspace } from "../src/app/sessions.ts";

const project = { id: "my-app", name: "my-app", icon: "folder", dot: "#abcdef", sessions: [
  { id: "welcome", title: "Welcome", letter: "W" },
  { id: "login-bug", title: "Fix the login bug", letter: "F" },
] };

test("fresh profiles and untouched legacy workspaces start empty", () => {
  for (const raw of [null, "{", "null", "{}", '{"projects":[null]}', JSON.stringify({ projects: [project] })]) {
    assert.deepEqual(restoreWorkspace(raw).projects, []);
  }
});

test("migration keeps edited chats, messages and drafts, discarding orphaned data", () => {
  const saved = {
    projects: [project], activeProjectId: project.id, activeSessionId: "login-bug",
    blocksBySession: { welcome: [{type: "user", text: "hello"}] },
    drafts: { "login-bug": "draft", removed: "deleted" },
  };
  const restored = restoreWorkspace(JSON.stringify(saved));
  assert.deepEqual(restored.blocksBySession, saved.blocksBySession);
  assert.deepEqual(restored.drafts, { "login-bug": "draft" });
  assert.equal(restored.activeSessionId, "login-bug");
  const renamed = { ...project, sessions: [{ ...project.sessions[0], title: "Edited" }] };
  assert.deepEqual(restoreWorkspace(JSON.stringify({ projects: [renamed] })).projects, [renamed]);
});

test("user projects survive reload and stale selections fall back to the first session", () => {
  const custom = { ...project, id: "p", name: "Design", sessions: [{ id: "s", title: "Plan", letter: "P" }] };
  const workspace = restoreWorkspace(JSON.stringify({ projects: [project, custom], activeSessionId: "removed" }));
  assert.deepEqual(workspace.projects, [custom]);
  assert.equal(workspace.activeSessionId, "s");
});
