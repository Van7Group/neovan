import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { APP_VERSION } from "../src/app/updates.ts";

const read = path => readFileSync(new URL("../" + path, import.meta.url), "utf8");

test("the app shows the version it is released with", () => {
  const { version } = JSON.parse(read("package.json"));
  assert.equal(APP_VERSION, version);
  assert.equal(JSON.parse(read("src-tauri/tauri.conf.json")).version, version);
  assert.equal(/^version = "(.+)"$/m.exec(read("src-tauri/Cargo.toml"))[1], version);
  const lock = JSON.parse(read("package-lock.json"));
  assert.deepEqual([lock.version, lock.packages[""].version], [version, version]);
  // Kept in the repository, so a release is built from the parts that were tested.
  assert.equal(/name = "neovan"\r?\nversion = "(.+)"/.exec(read("src-tauri/Cargo.lock"))[1], version);
});

test("the window has a strict content policy and one place that opens links", () => {
  const { app } = JSON.parse(read("src-tauri/tauri.conf.json"));
  const { csp } = app.security;
  assert.equal(csp["default-src"], "'self'");
  assert.equal(csp["script-src"], "'self'");
  assert.equal(csp["object-src"], "'none'");
  assert.doesNotMatch(JSON.stringify(csp), /unsafe-eval|\*/);
  // The native side builds the window, otherwise new windows are refused and links do nothing.
  assert.equal(app.windows[0].create, false);
  const native = read("src-tauri/src/lib.rs");
  assert.match(native, /on_new_window/);
  assert.ok(native.indexOf("single_instance::init") < native.indexOf("window_state::Builder"));
  // Closing hides the window, a question from the tray brings it back to the taskbar.
  assert.match(native, /on_window_event\(tray::on_window\)/);
  for (const right of ["minimize", "show"]) assert.ok(JSON.parse(read("src-tauri/capabilities/default.json")).permissions.includes("core:window:allow-" + right));
});

test("preparing the engine without SystemRoot says what is missing", { skip: process.platform !== "win32" || process.arch !== "x64" }, t => {
  const top = mkdtempSync(join(tmpdir(), "neovan-prepare-"));
  t.after(() => rmSync(top, { recursive: true, force: true }));
  // A copy without the engine, so it is not found ready.
  for (const dir of ["scripts", "src-tauri/engine"]) mkdirSync(join(top, dir), { recursive: true });
  cpSync("scripts/prepare-opencode.mjs", join(top, "scripts/prepare-opencode.mjs"));
  writeFileSync(join(top, "src-tauri/engine/LICENSE.txt"), "");
  const { status, stderr } = spawnSync(process.execPath, ["--import", "data:text/javascript,delete process.env.SystemRoot", join(top, "scripts/prepare-opencode.mjs")],
    { encoding: "utf8", timeout: 20_000, env: { ...process.env, TAURI_ENV_TARGET_TRIPLE: "" } });
  assert.equal(status, 1);
  assert.match(stderr, /SystemRoot is not set/);
});
