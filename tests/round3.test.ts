import { test } from "node:test";
import assert from "node:assert/strict";
import { AskQueue, SETTLE } from "../src/app/askQueue.ts";
import { backdrop, canReadAttachment, decodeText } from "../src/app/attachments.ts";
import { automatic, sensitive } from "../src/app/access.ts";
import { retryDelay } from "../src/app/fallback.ts";
import { applyReplacement, codexOrder, readProposals, runCodexTeam } from "../src/app/codexTeam.ts";
import { fill } from "../src/app/fill.ts";
import { orchestrate } from "../src/app/orchestrator.ts";
import { copiesHeld, holdCopies, remember } from "../src/app/prefs.ts";
import { readReply } from "../src/app/protocols.ts";
import { edited, type Task } from "../src/app/schedule.ts";

test("Codex profiles rotate only when enabled", () => {
  assert.deepEqual(codexOrder("acc2", ["acc2", "acc3"], false), ["acc2"]);
  assert.deepEqual(codexOrder("acc2", ["acc2", "acc3"], true, 1), ["acc3", "acc2"]);
});

test("Codex worker proposals stay within scope and require unique matches", () => {
  const json = (path: string) => JSON.stringify({ report: "done", edits: [{ path, find: "old", replace: "new" }] });
  const edit = readProposals(json("src/a.ts"), ["src"]).edits[0];
  assert.equal(applyReplacement("old text", edit), "new text");
  assert.throws(() => applyReplacement("old old", edit));
  for (const path of ["../outside", "src/../outside", ".git/config", "other/a.ts"]) assert.throws(() => readProposals(json(path), ["src"]));
});

test("Codex team applies proposals after read-only work", async () => {
  const calls: { inspect: boolean; profile: string }[] = [];
  const applied: string[] = [];
  const result = await runCodexTeam({ request: "edit", historyContext: "", profiles: ["acc2", "acc3"], limits: new Map(),
    stopped: () => false, progress: () => {}, display: () => {}, cancel: () => {}, wait: async () => false,
    call: async (profile, prompt, inspect, slot, show) => {
      calls.push({ inspect, profile });
      if (slot === 0 && inspect) show('{"jobs":[{"title":"Edit","kind":"edit","files":["src/a.ts"],"task":"Change old"}]}');
      else if (slot === 1) show('{"report":"changed","edits":[{"path":"src/a.ts","find":"old","replace":"new"}]}');
      else show("verified");
      return "ok";
    }, apply: async edits => { applied.push(...edits.map(e => e.path)); return { ok: true, note: "" }; } });
  assert.equal(result, "ok");
  assert.deepEqual(applied, ["src/a.ts"]);
  assert.ok(calls.some(c => c.inspect && c.profile === "acc3"));
  assert.ok(calls.some(c => !c.inspect));
});

test("a second press right after a question does not answer the next one", () => {
  let now = 1000, shown: string | null = null;
  const said: string[] = [];
  const queue = new AskQueue<string, never>(q => { shown = q; }, () => now);
  const ask = (name: string, owner?: string) => queue.ask(name, allow => said.push(name + " " + allow), owner);
  ask("npm test", "a"); ask("Remove-Item", "b"); ask("late", "a");
  now += SETTLE;
  assert.equal(queue.answer(true), true);
  assert.equal(shown, "Remove-Item");
  now += 150;
  assert.equal(queue.answer(true), false);
  assert.deepEqual(said, ["npm test true"]);
  // Stopping another chat leaves the question on the screen and its time alone.
  queue.dismiss("a");
  assert.equal(shown, "Remove-Item");
  now += SETTLE;
  assert.equal(queue.answer(false), true);
  assert.deepEqual(said, ["npm test true", "late false", "Remove-Item false"]);
  assert.equal(shown, null);
  assert.equal(queue.answer(true), false);
});

const plan = async (texts: string[]) => {
  const worked: string[] = [];
  let asked = 0;
  const outcome = await orchestrate({
    request: "r", stopped: () => false, cancel() {}, progress() {},
    plan: async () => ({ outcome: "ok", text: texts[Math.min(asked++, texts.length - 1)] }),
    work: async (_slot, job) => { worked.push(job.title); return { outcome: "ok", text: "done" }; },
    review: async () => "ok",
  } as Parameters<typeof orchestrate>[0]);
  return { outcome, worked, asked };
};
test("a plan is found among other words, and an unreadable one is asked for again", async () => {
  const good = JSON.stringify({ jobs: [{ title: "A {x}", task: 'say "}"' }] });
  for (const text of ["Here is the plan:\n" + good + "\nReady!", "```json\n" + good + "\n```", "<think>maybe {\"jobs\": later}</think>" + good, "I use {braces}. " + good, '{"plan":' + good + '}']) {
    assert.deepEqual(await plan([text]), { outcome: "ok", worked: ["A {x}"], asked: 1 }, text);
  }
  assert.deepEqual(await plan(["Sorry", good]), { outcome: "ok", worked: ["A {x}"], asked: 2 });
  const many = JSON.stringify({ jobs: Array.from({ length: 40 }, (_, i) => ({ title: "j" + i, task: "t" })) });
  const { worked } = await plan([many]);
  assert.ok(worked.length > 1 && worked.length < 40);
});

test("a reply that ends at the length limit is marked", async () => {
  const sse = (...events: object[]) => new Response(events.map(e => "data: " + JSON.stringify(e) + "\n\n").join(""), { headers: { "content-type": "text/event-stream" } });
  const none = () => {};
  const cut = [
    await readReply("chat-completions", sse({ choices: [{ delta: { content: "a" }, finish_reason: "length" }] }), none),
    await readReply("messages", sse({ type: "content_block_delta", delta: { type: "text_delta", text: "a" } }, { type: "message_delta", delta: { stop_reason: "max_tokens" } }, { type: "message_stop" }), none),
    await readReply("generate-content", sse({ candidates: [{ content: { parts: [{ text: "a" }] }, finishReason: "MAX_TOKENS" }] }), none),
    await readReply("responses", sse({ type: "response.output_text.delta", delta: "a" }, { type: "response.incomplete", response: { status: "incomplete", incomplete_details: { reason: "max_output_tokens" } } }), none),
  ];
  assert.deepEqual(cut.map(usage => usage.cut), [true, true, true, true]);
  assert.equal((await readReply("chat-completions", sse({ choices: [{ delta: { content: "a" }, finish_reason: "stop" }] }), none)).cut, undefined);
  await assert.rejects(readReply("responses", sse({ type: "response.output_text.delta", delta: "a" }, { type: "response.incomplete", response: { status: "incomplete", incomplete_details: { reason: "content_filter" } } }), none));
});

test("saving a form that was open while the task ran does not run it again", () => {
  const opened: Task = { id: "1", title: "t", prompt: "p", projectId: "x", access: "edits", on: true, when: { kind: "daily", time: "09:00" }, seen: 100, runs: [] };
  const now: Task = { ...opened, seen: 900, runs: [{ at: 900, sid: "s" }] };
  const saved = edited(now, { title: "new", prompt: opened.prompt, projectId: "x", access: "edits", when: opened.when });
  assert.deepEqual([saved.title, saved.seen, saved.runs.length], ["new", 900, 1]);
});

test("names keep their signs in texts", () => {
  assert.equal(fill("Files: {names}", { names: "a$&b.txt, $$.md, {count}.txt", count: 5 }), "Files: a$&b.txt, $$.md, {count}.txt");
  assert.equal(fill("{a} {b}", { a: 1 }), "1 {b}");
});

test("a full storage does not throw, and copies are held after damage", () => {
  const box = new Map<string, string>();
  let full = false;
  (globalThis as any).localStorage = { getItem: (k: string) => box.get(k) ?? null, removeItem: (k: string) => box.delete(k),
    setItem: (k: string, v: string) => { if (full) throw new DOMException("full", "QuotaExceededError"); box.set(k, v); } };
  assert.equal(copiesHeld(0), false);
  holdCopies(0);
  assert.equal(copiesHeld(24 * 60 * 60_000), true);
  assert.equal(copiesHeld(30 * 24 * 60 * 60_000), false);
  assert.equal(box.size, 0);
  full = true;
  assert.equal(remember("a", "b"), false);
});

test("text files of any age are read, others are not taken for text", () => {
  const bytes = (...codes: number[]) => new Uint8Array(codes);
  assert.equal(decodeText(new TextEncoder().encode("Привет, ї")), "Привет, ї");
  assert.equal(decodeText(bytes(0xcf, 0xf0, 0xe8, 0xe2, 0xe5, 0xf2, 0x21)), "Привет!");
  assert.equal(decodeText(bytes(0x63, 0x61, 0x66, 0xe9, 0x20, 0x61)), "café a");
  assert.equal(decodeText(bytes(0xff, 0xfe, 0x41, 0, 0x16, 0x04)), "AЖ");
  assert.equal(decodeText(bytes(0x41, 0, 0x42)), undefined);
  for (const name of ["Dockerfile", "data.jsonl", "a.dart", "Makefile", ".gitignore"]) assert.ok(canReadAttachment(new File(["x"], name)), name);
  for (const name of [".env", "a.exe"]) assert.ok(!canReadAttachment(new File(["x"], name)), name);
});

test("a drawing without a background stays readable", () => {
  const pixels = (...p: number[]) => new Uint8ClampedArray(p);
  assert.equal(backdrop(pixels(0, 0, 0, 255, 0, 0, 0, 0)), "#fff");
  assert.equal(backdrop(pixels(255, 255, 255, 255, 0, 0, 0, 0)), "#000");
  assert.equal(backdrop(pixels(9, 9, 9, 255)), undefined);
  assert.equal(backdrop(pixels(0, 0, 0, 0)), "#fff");
});

test("files with secrets and the folder of git are never touched without a question", () => {
  for (const path of [".git-credentials", ".pgpass", ".ssh/id_ecdsa", "keys/a.ppk", ".docker/config.json", "wp-config.php", "service-account-1.json", ".git/config"]) {
    assert.equal(sensitive({ kind: "read", label: "read: " + path, text: JSON.stringify({ path }) } as never), true, path);
  }
  const write = (path: string) => automatic("edits", "Build", { kind: "write", label: "write: " + path, text: "x" } as never);
  assert.equal(write("src/a.ts"), true);
  assert.equal(write(".gitignore"), true);
  for (const path of [".git/config", "sub/.git/hooks/pre-commit", ".GIT\\config"]) assert.equal(write(path), false, path);
});

test("the engine is tried again with longer and longer waits", () => {
  assert.deepEqual([1, 2, 3, 20].map(retryDelay), [30_000, 60_000, 120_000, 600_000]);
});

test("the crash screen does not promise that the chats are saved", async () => {
  const { readFile } = await import("node:fs/promises");
  const text = await readFile(new URL("../src/components/ErrorBoundary.tsx", import.meta.url), "utf8");
  assert.doesNotMatch(text, /are saved\.|сохранены|збережено|salvate/);
});
