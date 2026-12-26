import { test } from "node:test";
import assert from "node:assert/strict";
import { build } from "esbuild";
import { withCandidates, withFallback } from "../src/app/fallback.ts";
import { draftFiles } from "../src/app/draftStore.ts";
import { changedQueues, releaseQueue, restoredQueue } from "../src/app/queueStore.ts";
import { damaged, onlyChats, restoreWorkspace, saveWorkspace } from "../src/app/sessions.ts";
import { damagedTasks, due, lateOnce, pastOnce, type Task } from "../src/app/schedule.ts";
import { readImages, resentPrompt } from "../src/app/attachments.ts";
import { fileProblem } from "../src/app/remote.ts";
import { localChat, setKeyCounts, teamWorker } from "../src/app/localOpenCode.ts";
import { orchestrate } from "../src/app/orchestrator.ts";
import { teamModels } from "../src/app/ratings.ts";

const no = () => false;
const tick = () => new Promise(resolve => setTimeout(resolve, 5));
type Invoke = (name: string, args: any) => Promise<unknown> | unknown;
const native = (invoke: Invoke) => {
  (globalThis as any).window = { __TAURI_INTERNALS__: { transformCallback: () => 1, invoke: async (name: string, args: any) => invoke(name, args) } };
};

// These import without extensions, so they are bundled for the test.
const bundled = async (entry: string) => {
  const out = await build({ entryPoints: [entry], bundle: true, format: "esm", write: false, logLevel: "silent" });
  return import("data:text/javascript;base64," + Buffer.from(out.outputFiles[0].text).toString("base64"));
};
const team: typeof import("../src/app/team.ts") = await bundled("src/app/team.ts");
const { keyOrder, rememberKey }: typeof import("../src/app/keys.ts") = await bundled("src/app/keys.ts");

test("two runs of Orchestrator work at once with agents of their own, and one stops alone", async () => {
  const jobs = JSON.stringify({ jobs: [{ title: "A", task: "look at a" }, { title: "B", task: "look at b" }] });
  const live = new Map<number, (error?: string) => void>(), stopped: { worker?: number; slot?: number }[] = [], planners: number[] = [];
  native((name, args) => {
    if (name === "stop_opencode") { stopped.push(args); if (args.worker) live.get(args.worker)?.("closed"); return; }
    if (name !== "local_opencode") return null;
    if (!args.worker) { args.stream.onmessage("summary"); return; }
    if (!planners.includes(args.worker) && planners.length < 2 && (args.worker === 1 || args.worker === 7)) { planners.push(args.worker); args.stream.onmessage(jobs); return; }
    assert.ok(!live.has(args.worker), "agent " + args.worker + " is used twice");
    return new Promise<void>((resolve, reject) => live.set(args.worker, error => { live.delete(args.worker); if (error) reject(error); else { args.stream.onmessage("found"); resolve(); } }));
  });
  const halt = new Set<number>();
  const run = (slot: number) => team.runTeam({ root: "C:/p" + slot, model: "opencode/a-free", workerModel: "opencode/a-free", spare: [], limits: new Map(), profile: 0,
    history: [{ role: "system", content: "s" }, { role: "user", content: "check" }], slot, stopped: () => halt.has(slot), progress() {}, display() {},
    approve: async () => true, automatic: () => true, dismiss() {}, refresh() {}, changes() {} });
  const one = run(1), two = run(2);
  for (let i = 0; i < 100 && live.size < 4; i++) await tick();
  assert.deepEqual(planners.sort(), [1, 7]);
  assert.deepEqual([...live.keys()].sort((a, b) => a - b), [1, 2, 7, 8]);
  halt.add(1);
  team.stopTeam(1);
  assert.equal(await one, "cancelled");
  assert.deepEqual([...live.keys()].sort((a, b) => a - b), [7, 8]);
  assert.ok(stopped.every(s => s.worker ? s.worker <= 6 : s.slot === 1));
  for (const finish of [...live.values()]) finish();
  assert.equal(await two, "ok");
  assert.equal(new Set([1, 2, 3].flatMap(chat => [1, 2, 3, 4, 5, 6].map(n => teamWorker(chat, n)))).size, 18);
});

test("files of a draft survive another chat and a restart, and a send clears them everywhere", async () => {
  const disk = new Map<string, any>();
  const store: any = { save: async (r: any) => { disk.set(r.id, r); }, load: async (id: string) => disk.get(id), remove: async (id: string) => { disk.delete(id); } };
  const first = draftFiles(store), photo = new File(["x"], "photo.png", { type: "image/png" });
  assert.equal(await first.set("a", files => [...files, photo]), true);
  assert.deepEqual(first.of("b"), []);
  assert.deepEqual(first.of("a"), [photo]);
  const again = draftFiles(store);
  let told = 0;
  again.subscribe(() => { told++; });
  await Promise.all([again.load("a"), again.load("a")]);
  assert.deepEqual(again.of("a").map(f => f.name), ["photo.png"]);
  assert.equal(told, 1);
  again.setSending("a", true);
  assert.ok(again.sending("a") && !again.sending("b"));
  await again.set("a", () => []);
  assert.equal(disk.size, 0);
  // A large file is kept by name only and is never taken for a picture.
  await again.set("a", () => [{ name: "film.png", size: 30_000_000, type: "image/png" } as File]);
  assert.deepEqual([disk.get("a").files[0].name, disk.get("a").files[0].type], ["film.png", "application/octet-stream"]);
  assert.equal(await draftFiles({ ...store, save: async () => { throw Error("full"); } }).set("a", () => [photo]), false);
});

test("waiting messages come back after a restart and go out only on the user's word", () => {
  const item = { text: "later", custom: [] };
  const back = restoredQueue([{ sid: "a", items: [item, null as any] }, { sid: "gone", items: [item] }], { a: [{ text: "new", custom: [] }] }, new Set(["a"]));
  assert.deepEqual(Object.keys(back), ["a"]);
  assert.deepEqual(back.a.map(q => [q.text, !!q.held]), [["later", true], ["new", false]]);
  assert.ok(releaseQueue(back, "a").a.every(q => !q.held));
  assert.deepEqual(changedQueues({ a: back.a, b: [item] }, { a: back.a, c: [item] }), ["b", "c"]);
  const map = { a: 1, b: 2 };
  assert.equal(onlyChats(map, new Set(["a", "b"])), map);
  assert.deepEqual(onlyChats(map, new Set(["b"])), { b: 2 });
});

const project = { id: "p", name: "P", dot: "#000", icon: "folder", sessions: [{ id: "open", title: "o", letter: "A" }] };
const small = (room: number) => { const box = { value: "", setItem(_: string, v: string) { if (v.length > room) throw new DOMException("full", "QuotaExceededError"); box.value = v; } }; return box; };
test("a huge last message or picture, or a huge draft, does not stop saving", () => {
  const base = { projects: [project], activeProjectId: "p", activeSessionId: "open", drafts: {}, runs: [] };
  for (const last of [{ type: "assistant", text: "x".repeat(6_000_000) }, { type: "user", text: "see", images: ["data:image/png;base64," + "A".repeat(1_900_000)] }]) {
    const ws: any = { ...base, blocksBySession: { open: [{ type: "user", text: "first" }, last] } }, box = small(1_000_000);
    assert.notEqual(saveWorkspace(ws, box), ws);
    const back = restoreWorkspace(box.value).blocksBySession.open as any[];
    assert.equal(back[0].text, "first");
    assert.ok(last.text.startsWith(back[1].text.slice(0, 3)));
  }
  const box = small(1_000_000);
  saveWorkspace({ ...base, blocksBySession: {}, drafts: { open: "d".repeat(2_000_000) } } as any, box);
  assert.ok(restoreWorkspace(box.value).drafts.open.length >= 100_000);
});

test("an empty list of projects with chats is damage, and wrong fields of a reply are dropped", () => {
  const raw = JSON.stringify({ projects: [], blocksBySession: { s: [{ type: "user", text: "hi" }] } });
  assert.equal(damaged(raw), true);
  assert.deepEqual(restoreWorkspace(raw).projects[0].sessions.map(s => s.id), ["s"]);
  assert.equal(damaged(JSON.stringify({ projects: [], blocksBySession: {} })), false);
  const reply = restoreWorkspace(JSON.stringify({ projects: [project], blocksBySession: { open: [{ type: "assistant", text: "a", shots: "x", journal: 5, undo: {}, by: "M" }] } })).blocksBySession.open[0] as any;
  assert.deepEqual([reply.shots, "journal" in reply, "undo" in reply, reply.by], [[], false, false, "M"]);
  assert.deepEqual(readImages(["data:image/png;base64,%%%", "data:image/png;base64,QUJD"]), ["data:image/png;base64,QUJD"]);
});

test("the model hears that the contents of old files are gone", () => {
  assert.match(resentPrompt("do", "Files: a.txt", undefined), /not stored any more/);
  assert.doesNotMatch(resentPrompt("do", "Files: a.txt", [{ name: "a.txt", text: "body" }]), /not stored any more/);
});

const once = (at: number, extra: Partial<Task> = {}): Task => ({ id: "t", title: "T", prompt: "p", projectId: "p", access: "edits", on: true, when: { kind: "once", at }, seen: 1, runs: [], ...extra });
test("a single start that never happened is called missed, and its text can still be changed", () => {
  const now = Date.now(), week = 8 * 24 * 60 * 60_000;
  assert.equal(pastOnce(once(now - week), now), "missed");
  assert.equal(pastOnce(once(now - 1000), now), undefined);
  assert.notEqual(due(once(now - 1000), now), undefined);
  assert.equal(pastOnce(once(now - 1000, { seen: now - 1000, on: false, runs: [{ at: now, sid: "s" }] }), now), "done");
  assert.equal(pastOnce(once(now - 1000, { seen: now - 1000, on: false, runs: [{ at: now, problem: "x" }] }), now), "missed");
  const old = once(now - week);
  assert.equal(lateOnce(old, { ...old.when }, now), false);
  assert.equal(lateOnce(old, { kind: "once", at: now - 5 }, now), true);
  assert.equal(lateOnce({ ...old, seen: 0 }, old.when, now), true);
  assert.equal(damagedTasks(JSON.stringify([old])), false);
  assert.equal(damagedTasks(null), false);
  for (const raw of ["{", "{}", JSON.stringify([old, { ...old, id: "x", access: "root" }])]) assert.equal(damagedTasks(raw), true, raw);
});

test("a model that another chat uses now is no limit", async () => {
  const limits = new Map<string, number>();
  let go!: () => void;
  const gate = new Promise<void>(resolve => { go = resolve; });
  const first = withFallback(["m"], limits, no, async () => { await gate; return "ok"; });
  assert.equal(await withFallback(["m"], limits, no, async () => "ok"), "ok");
  go();
  assert.equal(await first, "ok");
  assert.equal(limits.size, 0);
});

test("a limit in the middle of work stays marked when every route ends", async () => {
  const until = Date.now() + 60_000, order = ["a", "b"].map(key => ({ key, label: key, value: key }));
  const result: any = await withCandidates(order, new Map(), no, async model => ({ name: model, until, ...(model === "a" && { partial: true }) }));
  assert.equal(result.partial, true);
  const told: boolean[] = [];
  let rounds = 0;
  await orchestrate({ request: "r", maxRounds: 5, stopped: no, cancel() {}, progress() {}, wait: async () => ++rounds < 3,
    plan: async () => ({ outcome: "ok", text: JSON.stringify({ jobs: [{ title: "A", task: "a" }, { title: "B", task: "b" }] }) }),
    work: async (_, job) => { told.push(!!job.cut); return job.title === "A" && !job.cut ? { outcome: { name: "m", until, partial: true }, text: "" } : { outcome: "ok", text: "done" }; },
    review: async () => "ok" });
  assert.ok(told.includes(true));
});

test("the next stored key takes the request over, and the pause ends with the first key", async () => {
  const turns = [{ role: "user" as const, content: "hi" }];
  let calls = 0;
  setKeyCounts({ groq: 2 });
  native((_, args) => { if (++calls === 1) throw "http:401"; args.stream.onmessage("yes"); });
  assert.equal(await localChat("groq/x", turns, () => {}, no), "ok");
  assert.equal(calls, 2);
  calls = 0;
  native(() => { throw ++calls === 1 ? "rate_limited:900000" : "rate_limited:60000"; });
  const limit: any = await localChat("groq/x", turns, () => {}, no);
  assert.ok(limit.until - Date.now() <= 60_000 && !limit.estimated && !limit.free);
  calls = 0;
  native(() => { calls++; throw "http:400:parameter"; });
  assert.equal(await localChat("groq/x", turns, () => {}, no), "refused:400:parameter");
  assert.equal(calls, 1);
  setKeyCounts({});
  calls = 0;
  native(() => { calls++; throw "tool_denied"; });
  assert.equal(await localChat("opencode/a-free", turns, () => {}, no), "toolDenied");
  native(() => { throw "interrupted"; });
  assert.equal(await localChat("opencode/a-free", turns, () => {}, no), "interrupted");
});

test("keys are tried in turn by name, also when some are not ready", () => {
  const box = new Map<string, string>();
  (globalThis as any).localStorage = { getItem: (k: string) => box.get(k) ?? null, setItem: (k: string, v: string) => { box.set(k, v); } };
  assert.deepEqual(keyOrder(["a", "b", "c"], () => true), ["a", "b", "c"]);
  rememberKey("b");
  assert.deepEqual(keyOrder(["a", "b", "c"], id => id !== "c"), ["a", "b"]);
  rememberKey("deleted");
  assert.deepEqual(keyOrder(["a", "b"], () => true), ["a", "b"]);
});

test("a team takes only models known to be free, and errors with files get plain words", () => {
  const chosen = { id: "x/y", ready: 1 }, unknown = { id: "opencode/deepseek-v4.1-flash-1214-free", ready: 1 };
  assert.equal(teamModels([chosen, unknown], chosen).lead, chosen);
  assert.equal(fileProblem("Restricted name"), "gitNoPreview");
  assert.equal(fileProblem("Access is denied. (os error 5)"), "fileFailed");
  assert.equal(fileProblem(Error("Reopen this folder to grant access").message), "folderReopen");
  assert.equal(fileProblem("something else"), undefined);
});

test("copying falls back to the old way, and a crash shows its own screen", async () => {
  const { copyText }: typeof import("../src/app/copyText.ts") = await bundled("src/app/copyText.ts");
  let focused = 0, copied = "", removed = 0;
  class Box { value = ""; style = {}; select() { copied = this.value; } remove() { removed++; } focus() { focused++; } }
  const document = { activeElement: new Box(), createElement: () => new Box(), querySelectorAll: () => [], body: { append() {} }, execCommand: () => true };
  Object.assign(globalThis, { document, HTMLElement: Box });
  Object.defineProperty(globalThis, "navigator", { configurable: true, value: { clipboard: { writeText: async () => { throw Error("denied"); } } } });
  assert.equal(await copyText("words"), true);
  assert.deepEqual([copied, focused, removed], ["words", 1, 1]);
  document.execCommand = () => { throw Error("no"); };
  assert.equal(await copyText("words"), false);
  assert.equal(removed, 2);
  const { ErrorBoundary } = await bundled("src/components/ErrorBoundary.tsx");
  Object.assign(document, { documentElement: { lang: "ru" } });
  assert.deepEqual(ErrorBoundary.getDerivedStateFromError(), { failed: true });
  const screen = new ErrorBoundary({ children: "page" });
  assert.equal(screen.render(), "page");
  screen.state = { failed: true };
  assert.equal(screen.render().props.role, "alert");
});
