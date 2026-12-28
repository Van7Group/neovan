import { percentLeft, periodName, planName, profileTitles, savedEmails } from "../src/app/codexAccounts.ts";
import { readModels, savedModels, turnModel } from "../src/app/codexModels.ts";
import { findAccount } from "../src/app/codexConnect.ts";
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { build } from "esbuild";
import { applyProposals, applyReplacement, readProposals, runCodexTeam, signedIn } from "../src/app/codexTeam.ts";
import { joinChanges, rewind, shownEdit, snapshots, type CodexEdit } from "../src/app/codexEdits.ts";
import { recorder, type Snapshot } from "../src/app/undo.ts";

const root = "C:\\proj";
const update = (path: string, diff: string, move_path: string | null = null): CodexEdit => ({ path: root + "\\" + path, kind: { type: "update", move_path }, diff });

test("an update of Codex is taken back to the exact old text", () => {
  assert.equal(rewind("one\r\nTWO\r\n", "@@ -1,2 +1,2 @@\n one\r\n-two\r\n+TWO\r\n"), "one\r\ntwo\r\n");
  // No line end at the end of the old file, and text after the diff.
  assert.equal(rewind("b\n", "@@ -1 +1 @@\n-a\n\\ No newline at end of file\n+b\n\n\nMoved to: C:\\proj\\moved.txt"), "a");
  assert.equal(rewind("1\n2\n3\n4\n5\n6\nLAST\nmore\n", "@@ -6,2 +6,3 @@\n 6\n-last\n\\ No newline at end of file\n+LAST\n+more\n"), "1\n2\n3\n4\n5\n6\nlast");
  // Only removed lines: the header names the line before them.
  assert.equal(rewind("a\nd\n", "@@ -2,2 +1,0 @@\n-b\n-c\n"), "a\nb\nc\nd\n");
  // Lines that look like headers of a diff are text.
  assert.equal(rewind("+++ y\n", "@@ -1 +1 @@\n--- x\n++++ y\n"), "-- x\n");
  // The file was changed by someone else.
  assert.equal(rewind("other\n", "@@ -1 +1 @@\n-a\n+b\n"), undefined);
});

test("edits of Codex get copies for undo", async () => {
  const disk: Record<string, string> = { "a.txt": "three\n", "new.txt": "n\n", "over.txt": "after\n", "to.txt": "B\n", "race.txt": "r\n" };
  const read = async (path: string) => { if (path === "bad.bin") throw Error("binary"); return disk[path.toLowerCase()] ?? null; };
  const add = (path: string, diff: string, old?: string | null): CodexEdit => ({ path: root + "\\" + path, kind: { type: "add" }, diff, old });
  const files = await snapshots(root, [
    update("a.txt", "@@ -1 +1 @@\n-one\n+two\n"), update("A.txt", "@@ -1 +1 @@\n-two\n+three\n"),
    add("new.txt", "n\n", null), add("over.txt", "after\n", "precious\n"), add("race.txt", "r\n", "r\n"),
    { path: root + "\\gone.txt", kind: { type: "delete" }, diff: "bye\n" },
    { ...update("from.txt", "@@ -1 +1 @@\n-b\n+B\n", root + "\\to.txt"), old: null },
    update("bad.bin", "@@ -1 +1 @@\n-b\n+B\n"),
  ], read);
  const of = (path: string) => files.find(f => f.path.toLowerCase() === path)!;
  assert.equal(of("a.txt").before, "one\n");
  assert.equal(of("a.txt").after, "three\n");
  assert.deepEqual(of("new.txt"), { path: "new.txt", before: null, after: "n\n" });
  assert.equal(of("over.txt").before, "precious\n");
  assert.deepEqual(of("gone.txt"), { path: "gone.txt", before: "bye\n", after: null });
  assert.deepEqual(of("from.txt"), { path: "from.txt", before: "b\n", after: null });
  assert.deepEqual(of("to.txt"), { path: "to.txt", before: null, after: "B\n" });
  // What stood there before is not certain, so undo leaves these alone.
  assert.equal(of("race.txt").blocked, true);
  assert.equal(of("bad.bin").blocked, true);
});

test("copies of a turn join the copies of earlier edits, unless the file changed in between", async () => {
  let saved: Snapshot[] = [];
  const copies = recorder(async () => null, [{ path: "a", before: "1", after: "2" }, { path: "b", before: "1", after: "2" }], files => { saved = files; });
  await copies.add([{ path: "a", before: "2", after: "3" }, { path: "b", before: "mine", after: "3" }]);
  assert.deepEqual(saved.find(f => f.path === "a"), { path: "a", before: "1", after: "3" });
  assert.equal(saved.find(f => f.path === "b")!.blocked, true);
});

test("new and deleted files are shown whole", () => {
  const add = shownEdit(root, { path: root + "\\src\\n.md", kind: { type: "add" }, diff: "x\n  - y\nz\n", old: null });
  assert.deepEqual([add.path, add.added, add.removed, add.lines], ["src/n.md", 3, 0, ["+x", "+  - y", "+z"]]);
  const gone = shownEdit(root, { path: root + "\\g", kind: { type: "delete" }, diff: "a\nb\n" });
  assert.deepEqual([gone.added, gone.removed], [0, 2]);
  const changed = shownEdit(root, update("a", "@@ -1,2 +1,2 @@\n one\r\n-two\r\n+TWO\r\n"));
  assert.deepEqual(changed.lines, [" one", "-two", "+TWO"]);
  const both = joinChanges([changed], [shownEdit(root, update("A", "@@ -1 +1 @@\n-x\n+y\n"))]);
  assert.deepEqual([both.length, both[0].added, both[0].removed], [1, 2, 2]);
});

test("a proposal with several lines fits a file with Windows line ends", () => {
  const edit = { path: "a", find: "one\ntwo", replace: "1\n2\n3" };
  assert.equal(applyReplacement("one\r\ntwo\r\nend\r\n", edit), "1\r\n2\r\n3\r\nend\r\n");
  assert.equal(applyReplacement("one\ntwo\nend\n", edit), "1\n2\n3\nend\n");
  assert.equal(applyReplacement("x\r\n", { path: "a", find: "x", replace: "x\ny" }), "x\r\ny\r\n");
});

test("a proposal is found after a message with braces", () => {
  const text = 'I look at {config} first.\n\n{"report":"ok","edits":[]}';
  assert.equal(readProposals(text, []).report, "ok");
});

test("proposals are applied as a whole, and a partial write is told", async () => {
  const disk = new Map([["a", "old"], ["b", "old"]]);
  let failing = "";
  const hands = (allow = true) => ({
    read: async (path: string) => disk.get(path) ?? null, allow: async (f: { path: string }) => allow || f.path !== "b",
    write: async (f: { path: string; after: string }) => { if (f.path === failing) throw Error("busy"); disk.set(f.path, f.after); },
  });
  const edit = (path: string, find = "old", replace = "new") => ({ path, find, replace });
  assert.equal((await applyProposals([edit("a"), edit("b", "missing")], hands())).ok, false);
  assert.equal((await applyProposals([edit("a"), edit("b")], hands(false))).ok, false);
  assert.equal(disk.get("a"), "old");
  failing = "b";
  assert.deepEqual(await applyProposals([edit("a"), edit("b")], hands()), { ok: false, note: "Applied: a. Not applied: b." });
  // Two edits of one file are one write.
  assert.deepEqual(await applyProposals([edit("a", "new", "one two"), edit("a", "two", "three")], hands()), { ok: true, note: "" });
  assert.equal(disk.get("a"), "one three");
});

test("only signed-in profiles take part", async () => {
  let now = 0;
  const asked: string[] = [];
  const signed = new Set(["acc2"]);
  const ready = signedIn(async id => { asked.push(id); if (id === "acc9") throw Error("no program"); return signed.has(id); }, () => now);
  assert.deepEqual(await ready.filter(["acc1", "acc2", "acc3", "acc9"], "acc1"), ["acc1", "acc2"]);
  signed.add("acc3");
  assert.equal(await ready.ask("acc3"), false);
  now = 61_000;
  assert.equal(await ready.ask("acc3"), true);
  await ready.ask("acc2");
  assert.equal(asked.filter(id => id === "acc2").length, 1);
  ready.forget("acc2"); signed.delete("acc2");
  assert.equal(await ready.ask("acc2"), false);
});

test("a limit in the middle of the work is waited for, and the lead learns about the earlier attempt", async () => {
  const pause = (partial: boolean) => ({ name: "acc1", until: Date.now() - 1, partial });
  let plans = 0;
  const prompts: string[] = [], waited: unknown[] = [];
  const result = await runCodexTeam({ request: "r", historyContext: "", profiles: ["acc1"], limits: new Map(), stopped: () => false,
    progress() {}, display() {}, cancel() {}, apply: async () => ({ ok: true, note: "" }),
    wait: async outcome => { waited.push(outcome); return true; },
    call: async (_profile, prompt, inspect, slot, show) => {
      if (slot === 0 && inspect) { if (!plans++) return pause(false); show('{"jobs":[{"title":"Look","task":"x"}]}'); return "ok"; }
      if (inspect) { show("seen"); return "ok"; }
      prompts.push(prompt);
      show("half of the answer");
      return prompts.length === 1 ? pause(true) : "ok";
    } });
  assert.equal(result, "ok");
  assert.equal(waited.length, 2);
  assert.ok(waited.every(w => typeof w === "object"));
  assert.doesNotMatch(prompts[0], /earlier attempt/);
  assert.match(prompts[1], /earlier attempt[\s\S]*half of the answer/);
});

test("the lead reads which proposed edits are on the disk", async () => {
  let review = "";
  await runCodexTeam({ request: "r", historyContext: "", profiles: ["acc1"], limits: new Map(), stopped: () => false,
    progress() {}, display() {}, cancel() {}, wait: async () => false, apply: async () => ({ ok: false, note: "Applied: a. Not applied: b." }),
    call: async (_profile, prompt, inspect, slot, show) => {
      if (slot === 0 && inspect) show('{"jobs":[{"title":"Edit","kind":"edit","files":["a","b"],"task":"x"},{"title":"Look","task":"y"}]}');
      else if (inspect) show('{"report":"done","edits":[{"path":"a","find":"x","replace":"y"}]}');
      else review = prompt;
      return "ok";
    } });
  assert.match(review, /Applied: a\. Not applied: b\./);
});

// codexChat with a pretend native side.
const store = new Map<string, string>();
Object.assign(globalThis, { localStorage: new Proxy({}, {
  get: (_, key) => key === "getItem" ? (k: string) => store.get(k) ?? null : key === "setItem" ? (k: string, v: string) => store.set(k, v)
    : key === "removeItem" ? (k: string) => store.delete(k) : undefined,
  ownKeys: () => [...store.keys()], getOwnPropertyDescriptor: () => ({ enumerable: true, configurable: true }),
}) });
type Native = { events: Record<string, unknown>[]; late?: boolean; fail?: boolean; sent: any[]; replies: any[] };
const native: Native = { events: [], sent: [], replies: [] };
Object.assign(globalThis, { nativeCodex: native });
const out = await build({ entryPoints: ["src/app/codex.ts"], bundle: true, format: "esm", write: false, logLevel: "silent", plugins: [{
  name: "native", setup(b) {
    b.onResolve({ filter: /^(react|@tauri-apps\/.*)$/ }, a => ({ path: a.path, namespace: "fake" }));
    b.onLoad({ filter: /.*/, namespace: "fake" }, () => ({ loader: "js", contents: `
      const n = globalThis.nativeCodex;
      export class Channel {}
      export const invoke = async (name, args) => {
        if (name !== "codex_answer") { n.replies.push(args); return; }
        n.sent.push(args.request);
        globalThis.nativeCodexChannel?.(args.onEvent);
        const send = () => { for (const e of n.events) args.onEvent.onmessage(e); args.onEvent.onmessage({ type: "end" }); };
        if (n.late) setTimeout(send, 30); else send();
        if (n.fail) throw "x";
      };
      export const listen = async () => () => {}, isTauri = () => false, getVersion = async () => "", check = async () => null, relaunch = async () => {};
      export const useCallback = f => f, useEffect = () => {}, useRef = v => ({ current: v }), useState = v => [v], createContext = () => ({}), useContext = () => ({}), useMemo = f => f();
      export default {};` }));
  } }] });
const codex: typeof import("../src/app/codex.ts") = await import("data:text/javascript;base64," + Buffer.from(out.outputFiles[0].text).toString("base64"));
const chat = async (events: Record<string, unknown>[], more: Partial<Native> & Partial<Parameters<typeof codex.codexChat>[0]> = {}) => {
  const { late, fail, ...options } = more;
  Object.assign(native, { events, late, fail, sent: [], replies: [] });
  const seen = { text: "", problems: [] as string[], steps: [] as unknown[], asked: [] as any[], made: [] as unknown[] };
  const outcome = await codex.codexChat({ sid: "s", root, profile: "acc1", name: "Main", cliPath: "", prompt: "next", freshPrompt: "whole", fresh: false,
    mode: "prompt", runs: new Map(), stopped: () => false, display: text => { seen.text = text; }, approve: async a => { seen.asked.push(a); return true; },
    problem: code => { seen.problems.push(code); }, step: s => { seen.steps.push(s); }, made: async e => { seen.made.push(...e); }, ...options });
  return { outcome, ...seen };
};

test("messages of one reply stand apart, and the end that comes late is not lost", async () => {
  const run = await chat([{ type: "delta", id: "1", text: "I " }, { type: "delta", id: "1", text: "look." }, { type: "delta", id: "2", text: "Done." }], { late: true });
  assert.equal(run.outcome, "ok");
  assert.equal(run.text, "I look.\n\nDone.");
});

test("a lost thread is continued with the whole conversation", async () => {
  await chat([{ type: "thread", threadId: "t1" }, { type: "delta", id: "1", text: "a" }]);
  await chat([{ type: "delta", id: "1", text: "b" }]);
  assert.deepEqual([native.sent[0].threadId, native.sent[0].prompt, native.sent[0].freshPrompt], ["t1", "next", "whole"]);
});

test("commands are shown as steps, and a question about edits shows the edits", async () => {
  const change = update("src\\a.ts", "@@ -1 +1 @@\n-x\n+y\n");
  const run = await chat([
    { type: "step", id: "c", kind: "run", text: "npm test" }, { type: "step", id: "c" },
    { type: "step", id: "e", kind: "edit", text: root + "\\src\\a.ts" },
    { type: "approval", id: "q", kind: "write", description: "paths", changes: [change] },
    { type: "change", change }, { type: "step", id: "e" }, { type: "delta", id: "1", text: "ok" }]);
  assert.deepEqual(run.steps, [{ kind: "run", text: "npm test", id: "c" }, undefined, { kind: "edit", text: "src/a.ts", id: "e" }, undefined]);
  assert.equal(run.asked[0].label, "src/a.ts");
  assert.deepEqual(run.asked[0].changes[0].lines, ["-x", "+y"]);
  assert.deepEqual(run.made, [change]);
  assert.deepEqual(native.replies, [{ id: "q", allow: true }]);
});

test("problems keep their reason, and a limit keeps its time", async () => {
  const failed = await chat([{ type: "error", code: "context" }], { fail: true });
  assert.deepEqual([failed.outcome, failed.problems], ["localError", ["context"]]);
  assert.equal((await chat([{ type: "error", code: "signIn" }], { fail: true })).outcome, "unavailable");
  assert.equal((await chat([{ type: "step", id: "c", kind: "run", text: "x" }, { type: "error", code: "signIn" }], { fail: true })).outcome, "localError");
  const resetsAt = Math.floor(Date.now() / 1000) + 600;
  const limit = { type: "limit", reason: "usageLimitExceeded", resetsAt, partial: true };
  assert.deepEqual((await chat([limit], { fail: true })).outcome, { name: "Main", until: resetsAt * 1000, estimated: false, partial: true });
  // A turn that only reads can be repeated.
  const inspect = await chat([{ type: "delta", id: "1", text: "x" }, limit], { fail: true, mode: "inspect" });
  assert.equal((inspect.outcome as { partial: boolean }).partial, false);
  assert.deepEqual((await chat([{ ...limit, reason: "projectSpendLimitExceeded" }], { fail: true })).problems, ["spend"]);
});

test("every code of the native side has words in every language", () => {
  const rust = readFileSync("src-tauri/src/codex.rs", "utf8").split("mod tests")[0];
  const codes = new Set([...rust.matchAll(/(?:Err\(|ok_or\(|\|_\| |=> |else \{ )"([a-zA-Z]+)"/g)].map(m => m[1]));
  for (const code of ["signIn", "cli", "network", "closed", "thread"]) assert.ok(codes.has(code), code);
  const known = ["start", "profile", "folder", "images", "cli", "closed", "inspect", "thread", "timeout", "signIn", "context", "busy", "network", "model", "policy", "sandbox", "turn", "spend", "access", "limit", "photo"];
  for (const lang of ["en", "ru", "uk", "ro"] as const) {
    const words = known.map(code => codex.codexProblem(lang, code));
    assert.equal(new Set(words).size, known.length, lang);
    for (const text of words) assert.doesNotMatch(text, /[·—–•]/);
    assert.match(codex.codexProblem(lang, "limit"), /\{name\}.*\{time\}/);
  }
});

test("one press finds an account that is signed in or prepares one", async () => {
  const run = async (rows: [string, string, boolean | "cli" | "broken"][], chosen = "", another = false) => {
    const made: string[] = [], asked: string[] = [];
    const found = await findAccount({
      profiles: async () => rows.map(([id, name]) => ({ id, name })),
      account: async id => {
        asked.push(id);
        const state = rows.find(r => r[0] === id)![2];
        if (typeof state === "string") throw state;
        return { signedIn: state, ordinaryUsageAllowed: null, primary: null, secondary: null };
      },
      create: async name => { made.push(name); return { id: "nv9", name }; },
    }, chosen, another);
    return { found, made, asked };
  };
  assert.deepEqual((await run([])).found, { id: "nv9", signIn: true });
  assert.deepEqual((await run([["default", "Codex", true]])).found, { id: "default", signIn: false });
  // The chosen one is asked first, and a check that fails does not stop the others.
  const chosen = await run([["default", "Codex", true], ["nv1", "Work", true]], "nv1");
  assert.deepEqual([chosen.found, chosen.asked], [{ id: "nv1", signIn: false }, ["nv1"]]);
  assert.deepEqual((await run([["acc2", "Codex 2", "broken"], ["nv1", "Work", true]])).found, { id: "nv1", signIn: false });
  // A profile of another program is never signed in, an own empty one is not left behind.
  assert.deepEqual((await run([["default", "Codex", false]])).found, { id: "nv9", signIn: true });
  const empty = await run([["default", "Codex", false], ["nv1", "ChatGPT", false]]);
  assert.deepEqual([empty.found, empty.made], [{ id: "nv1", signIn: true }, []]);
  const second = await run([["default", "Codex", true], ["nv1", "ChatGPT", true]], "", true);
  assert.deepEqual([second.found, second.made], [{ id: "nv9", signIn: true }, ["ChatGPT 2"]]);
  await assert.rejects(run([["default", "Codex", "cli"]]), e => e === "cli");
});

test("Codex accounts are shown by address, plan and the time of a limit", () => {
  const rows = [{ id: "default", name: "Codex" }, { id: "acc2", name: "Codex 2" }, { id: "nv1", name: "Work" }];
  assert.deepEqual(profileTitles(rows, { acc2: "a@b.c" }), { default: "Codex", acc2: "a@b.c", nv1: "Work" });
  assert.deepEqual(profileTitles(rows, { default: "a@b.c", acc2: "a@b.c" }), { default: "a@b.c (Codex)", acc2: "a@b.c (Codex 2)", nv1: "Work" });
  assert.deepEqual(savedEmails('{"acc2":"a@b.c","x y":"z","nv1":5}'), { acc2: "a@b.c" });
  assert.deepEqual([savedEmails("broken"), savedEmails(null)], [{}, {}]);
  assert.deepEqual(["plus", "enterprise_cbp_automation", "self_serve_business_prolite", "unknown", null].map(planName), ["Plus", "Enterprise", "Business", undefined, undefined]);
  assert.deepEqual([300, 1440, 10080, 43200].map(m => periodName(m, "ru")?.replace(/\s/g, " ")), ["5 часов", "1 день", "7 дней", "30 дней"]);
  assert.equal(periodName(null, "en"), undefined);
  assert.deepEqual([54, 100, 130, -1].map(percentLeft), [46, 0, 0, 100]);
});

test("the models of an account are offered as Codex lists them, and a turn asks only for what the account has", () => {
  const luna = { id: "luna", name: "Luna", about: undefined, standard: false, effort: "medium", efforts: ["low", "xhigh"] };
  const sol = { id: "sol", name: "sol", about: undefined, standard: true, effort: undefined, efforts: [] };
  const list = readModels([{ id: "luna", name: "Luna", effort: "medium", efforts: ["xhigh", "low", "persistent"] }, { id: "sol", standard: true }, { name: "x" }, null]);
  assert.deepEqual(list, [luna, sol]);
  assert.deepEqual([readModels(null), savedModels("broken"), savedModels(null), savedModels('{"nv1":[],"x y":[{"id":"a"}]}')], [[], {}, {}, {}]);
  assert.deepEqual(savedModels(JSON.stringify({ nv1: list })), { nv1: list });
  assert.deepEqual(turnModel(list, "luna", "xhigh"), { model: "luna", effort: "xhigh" });
  assert.deepEqual(turnModel(list, "luna", "max"), { model: "luna", effort: undefined });
  assert.deepEqual(turnModel(list, "gone", "low"), { model: "sol", effort: undefined });
  assert.deepEqual(turnModel([], "luna", "low"), {});
});

test("the chosen model and effort reach Codex", async () => {
  await chat([{ type: "delta", id: "1", text: "a" }], { model: "luna", effort: "low" });
  assert.deepEqual([native.sent[0].model, native.sent[0].effort], ["luna", "low"]);
});

test("what comes after the end of a reply changes nothing", async () => {
  await chat([{ type: "delta", id: "1", text: "a" }]);
  let shown = "", asked = 0;
  let onmessage: (event: any) => void = () => {};
  Object.assign(native, { events: { *[Symbol.iterator]() {} }, late: false, fail: false, sent: [], replies: [] });
  Object.assign(native.sent, { push: () => 0 });
  const channel = new Promise<void>(resolve => { (globalThis as any).nativeCodexChannel = (c: any) => { onmessage = c.onmessage; resolve(); }; });
  const done = codex.codexChat({ sid: "late", root, profile: "acc1", cliPath: "", prompt: "p", freshPrompt: "p", fresh: true, mode: "prompt",
    runs: new Map(), stopped: () => false, display: text => { shown = text; }, approve: async () => { asked++; return true; } });
  await channel;
  await done;
  onmessage({ type: "delta", id: "9", text: "late" });
  onmessage({ type: "approval", id: "q", kind: "command", description: "rm" });
  await new Promise(resolve => setTimeout(resolve, 5));
  assert.deepEqual([shown, asked, native.replies], ["", 0, []]);
});
