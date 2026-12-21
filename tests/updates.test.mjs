// Simulate the updater with a fake clock. No network or native calls.
import assert from "node:assert/strict";
import test from "node:test";
import { build } from "esbuild";

const bundle = await build({
  entryPoints: ["src/app/updates.ts"],
  bundle: true,
  format: "esm",
  write: false,
  plugins: [{
    name: "mock-updater",
    setup(api) {
      api.onResolve({ filter: /^@tauri-apps\// }, ({ path }) => ({ path, namespace: "mock" }));
      api.onLoad({ filter: /.*/, namespace: "mock" }, () => ({
        contents: `export const check = opts => __mock.check(opts)
                   export const relaunch = () => __mock.relaunch()`,
      }));
    },
  }],
});
const { watchUpdates } = await import("data:text/javascript;base64," + Buffer.from(bundle.outputFiles[0].contents).toString("base64"));
const interval = 900_000;
const flush = () => new Promise(resolve => setImmediate(resolve));

function setup(t, web = false) {
  let now = 1_000;
  t.mock.method(Date, "now", () => now);
  const notices = [];
  const events = [];
  const timers = new Map();
  globalThis.window = new EventTarget();
  globalThis.document = new EventTarget();
  Object.defineProperty(globalThis, "navigator", { value: { onLine: true }, configurable: true });
  window.setTimeout = (fn, delay) => timers.set(fn, [now + delay, fn]) && fn;
  window.clearTimeout = key => timers.delete(key);
  if (!web) window.__TAURI_INTERNALS__ = {};
  const fake = globalThis.__mock = {
    version: "1.0.0", busy: false, duringDownload() {},
    async check(opts) {
      events.push("check");
      assert.equal(opts.timeout, 20_000);
      if (!fake.version) return null;
      return {
        version: fake.version,
        async download(emit, opts) {
          events.push("download");
          assert.equal(opts.timeout, 300_000);
          emit({ event: "Started", data: { contentLength: 100 } });
          emit({ event: "Progress", data: { chunkLength: 40 } });
          await fake.duringDownload();
          emit({ event: "Finished" });
        },
        async close() { events.push("close"); },
        async install() { events.push("install"); },
      };
    },
    async relaunch() { events.push("relaunch"); },
  };
  globalThis.fetch = async (_url, opts) => {
    events.push("fetch");
    assert.ok(opts.signal instanceof AbortSignal);
    return Response.json({ tag_name: "v" + fake.version });
  };
  const watcher = watchUpdates(n => notices.push(n), () => fake.busy);
  t.after(() => watcher.stop());
  const tick = async (delta, wake = false) => {
    now += delta;
    if (wake) window.dispatchEvent(new Event("focus"));
    for (const [at, fn] of [...timers.values()]) {
      if (at <= now) { timers.delete(fn); fn(); }
    }
    await flush();
  };
  return { watcher, notices, events, tick, fake, timers };
}

test("startup only checks, downloads require a click", async t => {
  const { tick, events, notices, watcher } = setup(t);
  await tick(1499);
  assert.deepEqual(events, []);
  await tick(1);
  assert.deepEqual(events, ["check", "close"]);
  assert.equal(notices.at(-1).phase, "available");
  await watcher.install();
  assert.deepEqual(events.slice(2), ["check", "download", "install", "relaunch", "close"]);
  assert.ok(notices.some(n => n?.percent === 40 && n.bytes === 40 && n.total === 100));
  assert.ok(notices.some(n => n?.phase === "preparing"));
});

test("startup activity prevents auto-install, repeated checks respect dismiss per version", async t => {
  const { tick, events, notices, watcher, fake } = setup(t);
  window.dispatchEvent(new Event("pointerdown"));
  await tick(1500);
  assert.deepEqual(events, ["check", "close"]);
  watcher.dismiss();
  await tick(interval - 1, true);
  assert.equal(events.length, 2);
  await tick(1, true);
  assert.deepEqual(events, ["check", "close", "check", "close"]);
  assert.equal(notices.at(-1), null);
  fake.version = "1.1.0";
  await tick(interval);
  assert.deepEqual(notices.at(-1), { version: "1.1.0", phase: "available" });
  assert.equal(events.includes("download"), false);
});

test("starting a chat during download defers installation until requested while idle", async t => {
  const { tick, events, notices, watcher, fake } = setup(t);
  fake.duringDownload = () => window.dispatchEvent(new Event("input"));
  await tick(1500);
  events.length = 0;
  await watcher.install();
  assert.deepEqual(events, ["check", "download"]);
  assert.equal(notices.at(-1).phase, "ready");
  fake.busy = true;
  watcher.install();
  await flush();
  assert.equal(events.length, 2);
  fake.busy = false;
  fake.duringDownload = () => {};
  watcher.install();
  await flush();
  assert.deepEqual(events.slice(2), ["install", "relaunch", "close"]);
});

test("no install for a different version or a failed download", async t => {
  const { notices, events, watcher, fake } = setup(t);
  await watcher.checkForUpdates();
  fake.version = "1.2.0";
  watcher.install();
  await flush();
  assert.equal(notices.at(-1).phase, "available");
  assert.equal(events.includes("download"), false);
  fake.duringDownload = () => { throw new Error("network"); };
  watcher.install();
  await flush();
  assert.equal(notices.at(-1).phase, "failed");
  assert.deepEqual(events.slice(-3), ["check", "download", "close"]);
});

test("offline and wake, overlapping Settings checks, web link only, cleanup", async t => {
  const { tick, notices, events, watcher, timers } = setup(t, true);
  navigator.onLine = false;
  await tick(1_500);
  assert.deepEqual(events, []);
  navigator.onLine = true;
  window.dispatchEvent(new Event("online"));
  const [a, b] = await Promise.all([watcher.checkForUpdates(), watcher.checkForUpdates()]);
  assert.equal(a.url, "https://github.com/Van7Group/neovan/releases/latest");
  assert.deepEqual(a, b);
  assert.deepEqual(events, ["fetch"]);
  assert.equal(notices.at(-1).phase, "available");
  await tick(interval, true);
  assert.deepEqual(events, ["fetch", "fetch"]);
  watcher.stop();
  await tick(interval, true);
  window.dispatchEvent(new Event("online"));
  assert.equal(timers.size, 0);
  assert.equal(events.length, 2);
});

test("unmount during download releases the native resource and never installs", async t => {
  const { tick, events, fake, watcher, timers } = setup(t);
  fake.duringDownload = () => watcher.stop();
  await tick(1_500);
  events.length = 0;
  await watcher.install();
  assert.equal(timers.size, 0);
  assert.deepEqual(events, ["check", "download", "close"]);
});

test("early timer is rearmed, overdue startup after wake only offers an update", async t => {
  const { tick, timers, notices, events } = setup(t);
  await tick(1499);
  const [[, callback]] = timers.values();
  timers.clear();
  callback();
  assert.equal(timers.size, 1);
  await tick(interval, true);
  assert.deepEqual(events, ["check", "close"]);
  assert.equal(notices.at(-1).phase, "available");
});

test("install click waits for a concurrent check and duplicate clicks are ignored", async t => {
  const { watcher, events } = setup(t);
  await watcher.checkForUpdates();
  const check = watcher.checkForUpdates();
  await Promise.all([check, watcher.install(), watcher.install()]);
  assert.deepEqual(events, ["check", "close", "check", "close", "check", "download", "install", "relaunch", "close"]);
});

test("scrolling does not interrupt installation", async t => {
  const { tick, watcher, events, fake } = setup(t);
  fake.duringDownload = () => window.dispatchEvent(new Event("wheel"));
  await tick(1500);
  await watcher.install();
  assert.deepEqual(events.slice(-4), ["download", "install", "relaunch", "close"]);
});

test("recheck retains a downloaded package until superseded or dismissed", async t => {
  const { watcher, events, fake, notices } = setup(t);
  fake.duringDownload = () => watcher.markActivity();
  await watcher.checkForUpdates();
  await watcher.install();
  await watcher.checkForUpdates();
  assert.equal(notices.at(-1).phase, "ready");
  fake.version = "2.0.0";
  await watcher.checkForUpdates();
  assert.equal(notices.at(-1).phase, "available");
  assert.equal(events.filter(e => e === "close").length, 4);
  await watcher.install();
  watcher.dismiss();
  assert.equal(events.at(-1), "close");
});
