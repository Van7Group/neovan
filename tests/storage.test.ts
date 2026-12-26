import { test } from "node:test";
import assert from "node:assert/strict";
import { damaged, restoreWorkspace, saveWorkspace, SESSION_KEY } from "../src/app/sessions.ts";
import { moveKeys } from "../src/app/moveKeys.ts";
import { describe, record, report } from "../src/app/diagnostics.ts";

const session = (id: string) => ({ id, title: id, letter: "A" });
const project = { id: "p", name: "P", dot: "#000", icon: "folder", sessions: [session("old"), session("open")] };
// Storage with room for a number of characters, like the browser's own.
const small = (room: number) => { const box = { value: "", setItem(_: string, v: string) { if (v.length > room) throw new DOMException("full", "QuotaExceededError"); box.value = v; } }; return box; };
const image = "data:image/png;base64," + "A".repeat(50_000);

test("a full storage gives up pictures and long texts of old chats, never the open one or the user's words", () => {
  const ws: any = { projects: [project], activeProjectId: "p", activeSessionId: "open", drafts: { open: "draft" }, runs: [], blocksBySession: {
    old: [{ type: "user", text: "question", images: [image] }, { type: "assistant", text: "a".repeat(60_000) }],
    open: [{ type: "user", text: "now", images: [image] }, { type: "assistant", text: "b".repeat(20_000) }] } };
  const box = small(90_000), kept = saveWorkspace(ws, box);
  assert.notEqual(kept, ws);
  const back = restoreWorkspace(box.value);
  assert.deepEqual(back.blocksBySession.open, ws.blocksBySession.open);
  assert.equal(back.drafts.open, "draft");
  assert.equal((back.blocksBySession.old[0] as any).text, "question");
  assert.equal((back.blocksBySession.old[0] as any).images, undefined);
  assert.ok((back.blocksBySession.old[1] as any).text.length < 60_000);
  // The chats on the screen stay as they are.
  assert.equal(ws.blocksBySession.old[0].images.length, 1);
  assert.equal(saveWorkspace(ws, small(1e6)), ws);
  assert.throws(() => saveWorkspace(ws, small(10)), { name: "QuotaExceededError" });
});

test("one huge message in the open chat no longer blocks saving", () => {
  const ws: any = { projects: [project], activeProjectId: "p", activeSessionId: "open", drafts: {}, runs: [],
    blocksBySession: { open: [{ type: "assistant", text: "x".repeat(6_000_000) }, { type: "user", text: "last" }] } };
  const box = small(5_000_000);
  saveWorkspace(ws, box);
  assert.equal((restoreWorkspace(box.value).blocksBySession.open.at(-1) as any).text, "last");
});

test("a damaged workspace is recognised and its chats are saved from it", () => {
  for (const raw of ["{", "null", "[]", '"x"', '{"blocksBySession":{}}', '{"projects":5}']) assert.equal(damaged(raw), true, raw);
  for (const raw of [null, "", JSON.stringify({ projects: [] })]) assert.equal(damaged(raw), false, String(raw));
  const back = restoreWorkspace(JSON.stringify({ activeSessionId: "s2", blocksBySession: { s1: [{ type: "user", text: "first words\nmore" }], s2: [{ type: "assistant", text: "answer" }], bad: 7 } }));
  assert.equal(back.projects.length, 1);
  assert.deepEqual(back.projects[0].sessions.map(s => s.id), ["s1", "s2"]);
  assert.equal(back.projects[0].sessions[0].title, "first words");
  assert.equal(back.activeSessionId, "s2");
  // One bad project does not take the others with it.
  assert.equal(restoreWorkspace(JSON.stringify({ projects: [{ id: "x", name: "X", sessions: [null, 5] }, project], blocksBySession: { old: [{ type: "user", text: "a", quotes: 5 }] } })).projects.length, 1);
});

test("a reply that was cut off before its first word stays, marked as cut off", () => {
  const back = restoreWorkspace(JSON.stringify({ projects: [project], blocksBySession: { open: [{ type: "user", text: "hello" }, { type: "assistant", text: "", journal: "j" }] } }));
  assert.deepEqual(back.blocksBySession.open, [{ type: "user", text: "hello" }, { type: "assistant", text: "", journal: "j", cut: true }]);
});

test("every old key moves, also a second one of the same provider, and a failure keeps the rest", async () => {
  const sent: string[] = [], removed: string[] = [];
  const all = [["1", "groq"], ["2", "groq"], ["3", "openrouter"], ["4", "opencode"]].map(([id, provider]) => ({ id, provider, secret: "k" + id }));
  const ids = await moveKeys(all, async (id, key) => { sent.push(id + key); return [id]; }, id => removed.push(id));
  assert.deepEqual(sent, ["groqk1", "groqk2", "openrouterk3"]);
  assert.deepEqual(removed, ["1", "2", "3"]);
  assert.deepEqual(ids, ["openrouter"]);
  removed.length = 0;
  await assert.rejects(moveKeys(all, async (_, key) => { if (key === "k2") throw "storage"; return []; }, id => removed.push(id)));
  assert.deepEqual(removed, ["1"]);
});

test("the report for help holds codes and models, never keys", () => {
  record("model", "refused:400:parameter", "groq/allam-2-7b", 6);
  record("window", describe(new TypeError("bad key gsk_abcdefghijklmnopqrstuvwxyz0123 in x")));
  for (let i = 0; i < 250; i++) record("model", "429", "m" + i);
  record("model", "refused:400:parameter", "groq/allam-2-7b", 6);
  const text = report("0.0.1");
  assert.match(text, /0\.0\.1/);
  assert.match(text, /refused:400:parameter groq\/allam-2-7b profile 6/);
  assert.equal(text.split("\n").filter(l => /^\d{4}-/.test(l)).length, 200);
  assert.doesNotMatch(describe(Error("gsk_abcdefghijklmnopqrstuvwxyz0123")), /abcdefgh/);
});
