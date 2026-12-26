import { test } from "node:test";
import assert from "node:assert/strict";
import { removeProject, restoreWorkspace, recordRun, saveWorkspace, removeQueued, navigateHistory, chatSearchText, type TeamRun } from "../src/app/sessions.ts";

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

const run: TeamRun = {
  id: "run", sid: "welcome", startedAt: 1700000000000, title: "Review project", phase: "done",
  jobs: [{title: "Inspect", task: "Read file", kind: "explore", files: [], status: "done", report: "Test result"}],
};
const base = { projects: [project], drafts: {welcome: "draft"} };
test("team history retains completed reports and never resumes a live job", () => {
  const running = {...run, phase:"exploring", jobs:[...run.jobs,
    {...run.jobs[0], kind:"edit", files:["src/a"], status:"running", report:undefined}]};
  const ws = restoreWorkspace(JSON.stringify({...base, runs:[running]}));
  assert.equal(ws.runs[0].phase, "interrupted");
  assert.equal(ws.runs[0].jobs[1].status, "cancelled");
  assert.deepEqual(ws.runs[0].jobs[0],run.jobs[0]);
  assert.deepEqual(restoreWorkspace(JSON.stringify(ws)).runs, ws.runs);
  assert.deepEqual(restoreWorkspace(JSON.stringify(base)).runs, []);
});
test("stale or corrupted reports cannot discard a valid workspace", () => {
  const runs = [null, {...run,sid:"other"}, {...run,jobs:[null]}, {...run,phase:"unknown"}, run];
  const ws = restoreWorkspace(JSON.stringify({...base,runs}));
  assert.deepEqual(ws.runs,[run]);
  assert.deepEqual(ws.drafts, base.drafts);
});
test("one snapshot per run and bounded history per session and workspace", () => {
  let runs = [run];
  for(let i=0;i<15;i++) runs=recordRun(runs,{...run,id:String(i)});
  assert.equal(runs.length,10);
  assert.equal(runs[0].id,"14");
  runs=recordRun(runs,{...runs[0],phase:"failed"});
  assert.equal(runs[0].phase,"failed");
  assert.equal(runs[1].id,"13");
  for(let i=0;i<70;i++) runs=recordRun(runs,{...run,id:"r"+i,sid:"s"+i});
  assert.equal(runs.length,50);
});
test("storage quota favors the workspace over reports and propagates non-quota errors", () => {
  const ws = restoreWorkspace(JSON.stringify({...base,runs:[run]}));
  const kept = saveWorkspace(ws, { setItem(_, value) {
    const stored=JSON.parse(value);
    if (stored.runs.length) throw new DOMException("full","QuotaExceededError");
    assert.deepEqual(stored.drafts,base.drafts);
  }});
  assert.deepEqual(kept.runs,[]);
  assert.throws(()=>saveWorkspace(ws,{setItem(){throw Error("denied")}}), /denied/);
});

test("restoring two chats preserves report order without mixing sessions", () => {
  const runs = [run, {...run, id:"second", sid:"login-bug", phase:"cancelled"}];
  const restored = restoreWorkspace(JSON.stringify({...base,runs,drafts:{welcome:"A","login-bug":"B"}}));
  assert.deepEqual(restored.runs,runs);
  restored.drafts = {welcome:"A"};
  assert.deepEqual(restoreWorkspace(JSON.stringify(restored)).runs,[run]);
});

test("removing a project cleans only its chats, drafts and reports and selects a remaining session", () => {
  const other = { ...project, id:"other", sessions:[{id:"alt",title:"Alt",letter:"A"}] };
  const state = restoreWorkspace(JSON.stringify({ projects:[project,other], runs:[run], drafts:{welcome:"draft",alt:"keep"},
    blocksBySession:{welcome:[{type:"user",text:"hello"}]} }));
  const next = removeProject(state, project.id);
  assert.equal(next.activeSessionId,"alt");
  assert.deepEqual(next.drafts,{alt:"keep"});
  assert.deepEqual(next.runs,[]);
  assert.deepEqual(next.blocksBySession,{});
  assert.equal(removeProject(state,"other").activeSessionId, "welcome");
  assert.equal(removeProject(next,"other").activeSessionId,"unsaved");
  assert.equal(state.projects.length,2);
});

import { readQuotes, withQuotes } from "../src/app/quotes.ts";

test("quotes stay with their comment and multiline code remains quoted", () => {
  const ref = {id:"1",source:"Agent",text:"first\n  second",comment:"why?"};
  assert.equal(withQuotes("unchanged"),"unchanged");
  assert.equal(withQuotes("also", [ref]),"> Agent\n> first\n>   second\n\nwhy?\n\nalso");
  assert.deepEqual(readQuotes([null, ref, ref, { ...ref, id:"2", comment:42 }]), [ref]);
});

test("quote-only replies and drafts survive reload and follow session removal", () => {
  const ref = {id:"a",source:"Assistant",text:"a line",comment:"explain"};
  const p = { ...project, sessions:[{id:"s", title:"One",letter:"O"}] };
  const block = {type:"user",text:"",quotes:[ref]};
  const ws = restoreWorkspace(JSON.stringify({projects:[p],blocksBySession:{s:[block]},quoteDrafts:{s:[ref],unknown:[ref]}}));
  assert.deepEqual(ws.blocksBySession.s,[block]);
  assert.deepEqual(ws.quoteDrafts,{s:[ref]});
  assert.deepEqual(removeProject(ws,p.id).quoteDrafts,{});
});

test("removeQueued drops one queued message and clears the session when empty", () => {
  const q = { a: ["one", "two", "three"], b: ["x"] };
  assert.deepEqual(removeQueued(q, "a", 1), { a: ["one", "three"], b: ["x"] });
  // Removing the last item of a session drops the session key entirely.
  assert.deepEqual(removeQueued(q, "b", 0), { a: ["one", "two", "three"] });
  // Out-of-range index and unknown session return the map unchanged (same ref).
  assert.equal(removeQueued(q, "a", 9), q);
  assert.equal(removeQueued(q, "z", 0), q);
  // Other sessions are never touched.
  assert.deepEqual(removeQueued(q, "a", 0).b, ["x"]);
});

test("navigateHistory walks sent messages up and down and restores the live draft", () => {
  const h = ["first", "second", "third"]; // oldest -> newest
  // Up from the draft (index 0) steps to the newest, then older.
  assert.deepEqual(navigateHistory(h, 0, "up", "typing"), { index: 1, text: "third" });
  assert.deepEqual(navigateHistory(h, 1, "up", "typing"), { index: 2, text: "second" });
  assert.deepEqual(navigateHistory(h, 3, "up", "typing"), null); // already at the oldest
  // Down returns toward the draft; index 0 restores the live draft.
  assert.deepEqual(navigateHistory(h, 2, "down", "typing"), { index: 1, text: "third" });
  assert.deepEqual(navigateHistory(h, 1, "down", "typing"), { index: 0, text: "typing" });
  assert.deepEqual(navigateHistory(h, 0, "down", "typing"), null); // already at the draft
  assert.equal(navigateHistory([], 0, "up", "x"), null);
});

test("chatSearchText gathers message bodies and quote text, lowercased", () => {
  const blocks = [
    { type: "user", text: "Fix the LOGIN bug", quotes: [{ id: "1", source: "a.ts", text: "const user", comment: "why here?" }] },
    { type: "assistant", text: "Done in Auth.ts" },
    { type: "tools", segs: [{ t: "ran" }] }, // no text field: skipped without error
    { type: "changed", count: 2 },
  ];
  const s = chatSearchText(blocks);
  assert.match(s, /fix the login bug/);
  assert.match(s, /done in auth\.ts/);
  assert.match(s, /const user/);
  assert.match(s, /why here\?/);
  assert.equal(s, s.toLowerCase());
  assert.equal(chatSearchText(undefined), "");
  assert.equal(chatSearchText([]), "");
});

test("names of attached files stay with a message after a restart", () => {
  const session = { id: "s", title: "T", letter: "T" }, project = { id: "p", name: "P", dot: "#000", sessions: [session] };
  const blocks = [{ type: "user", text: "do it", files: ["task.md", 5, ""], attached: "f1" }, { type: "user", text: "old", attached: "f2" }];
  assert.deepEqual(restoreWorkspace(JSON.stringify({ projects: [project], blocksBySession: { s: blocks } })).blocksBySession.s,
    [{ type: "user", text: "do it", files: ["task.md"], attached: "f1" }, { type: "user", text: "old" }]);
});
