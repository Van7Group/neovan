import { test } from "node:test";
import assert from "node:assert/strict";
import { initialProjects } from "../src/data/mock.ts";
import { restoreWorkspace } from "../src/app/sessions.ts";

test("restores the active project, renamed session and draft without reviving deleted chats", () => {
  const saved = restoreWorkspace(null, initialProjects);
  saved.projects = structuredClone(initialProjects);
  saved.projects[1].sessions = [{ id: "new", title: "Design", letter: "D" }];
  saved.activeProjectId = "website";
  saved.activeSessionId = "new";
  saved.drafts = { new: "draft", landing: "removed" };
  saved.blocksBySession = {
    landing: [{ type: "user", text: "removed" }],
    new: [{ type: "user", text: "hello" }, { type: "assistant", text: "reply" }],
  };
  const restored = restoreWorkspace(JSON.stringify(saved), initialProjects);
  assert.equal(restored.activeProjectId, "website");
  assert.equal(restored.activeSessionId, "new");
  assert.deepEqual(restored.projects, saved.projects);
  assert.deepEqual(restored.drafts, { new: "draft" });
  assert.deepEqual(restored.blocksBySession, { new: saved.blocksBySession.new });
});

test("invalid data falls back safely and stale selection stays in the same project", () => {
  const initial = restoreWorkspace(null, initialProjects);
  for (const raw of ["{", "null", "{}", '{"projects":[null]}']) {
    assert.deepEqual(restoreWorkspace(raw, initialProjects), initial);
  }
  const raw = JSON.stringify({ ...initial, activeProjectId: "website", activeSessionId: "deleted" });
  assert.equal(restoreWorkspace(raw, initialProjects).activeSessionId, "landing");
});
