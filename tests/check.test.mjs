import assert from "node:assert/strict";
import { test } from "node:test";
import { readCheck, readCheckResult, repairPrompt, suggestCheck, verdict } from "../src/app/check.ts";

const disk = files => async path => { if (!(path in files)) return null; return files[path]; };

test("the check is guessed from the files of the project", async () => {
  const pkg = scripts => JSON.stringify({ scripts });
  const guess = (files, server = false) => suggestCheck(disk(files), server);
  assert.equal(await guess({ "package.json": pkg({ test: "vitest run" }) }), "npm.cmd test");
  assert.equal(await guess({ "package.json": pkg({ test: "vitest run" }) }, true), "npm test");
  assert.equal(await guess({ "package.json": pkg({ test: 'echo "Error: no test specified" && exit 1', build: "tsc" }) }), "npm.cmd run build");
  assert.equal(await guess({ "package.json": pkg({ test: "x" }), "pnpm-lock.yaml": "x" }, true), "pnpm test");
  const big = async path => { if (path === "pnpm-lock.yaml") throw "Expected UTF-8 text up to 128 KiB"; return path === "package.json" ? pkg({ test: "x" }) : null; };
  assert.equal(await suggestCheck(big, true), "pnpm test");
  assert.equal(await guess({ "Cargo.toml": "[package]" }), "cargo test");
  assert.equal(await guess({ "pyproject.toml": "[tool.pytest.ini_options]" }), "python -m pytest -q");
  assert.equal(await guess({ "pyproject.toml": "[tool.pytest.ini_options]" }, true), "python3 -m pytest -q");
  assert.equal(await guess({ "go.mod": "module x" }), "go test ./...");
  assert.equal(await guess({ "package.json": "{broken" }), "");
  assert.equal(await suggestCheck(async () => { throw "no"; }, false), "");
});

test("the exit code decides, whatever the text says", () => {
  assert.deepEqual(verdict("npm test", "exit code: 0\n0 errors\n"), { command: "npm test", ok: true, output: "0 errors" });
  assert.deepEqual(verdict("npm test", "exit code: 1\nall fine"), { command: "npm test", ok: false, output: "all fine" });
  assert.equal(verdict("x", "exit status: 2\n").ok, false);
  assert.equal(verdict("x", "signal: 9 (SIGKILL)\n").ok, false);
  const long = verdict("x", "exit code: 1\n" + "a".repeat(9000) + "END");
  assert.ok(long.output.length <= 4000 && long.output.endsWith("END"));
});

test("the agent gets the output and is told not to bend the tests", () => {
  const text = repairPrompt({ command: "npm test", ok: false, output: "1 failed" });
  assert.match(text, /npm test/);
  assert.match(text, /1 failed/);
  assert.match(text, /do not weaken/i);
});

test("damaged records are dropped", () => {
  assert.deepEqual(readCheck({ command: "npm test", on: true, extra: 1 }), { command: "npm test", on: true });
  assert.equal(readCheck({ command: " ", on: true }), undefined);
  assert.equal(readCheck("npm test"), undefined);
  assert.deepEqual(readCheckResult({ command: "a", ok: true, output: "b" }), { command: "a", ok: true, output: "b" });
  assert.equal(readCheckResult({ command: "a", ok: "yes", output: "b" }), undefined);
});
