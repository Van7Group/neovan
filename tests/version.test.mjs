import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { APP_VERSION } from "../src/app/updates.ts";

const read = path => readFileSync(new URL("../" + path, import.meta.url), "utf8");

test("the app shows the version it is released with", () => {
  const { version } = JSON.parse(read("package.json"));
  assert.equal(APP_VERSION, version);
  assert.equal(JSON.parse(read("src-tauri/tauri.conf.json")).version, version);
  assert.equal(/^version = "(.+)"$/m.exec(read("src-tauri/Cargo.toml"))[1], version);
});
