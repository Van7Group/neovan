import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";

test("UI labels use spacing instead of ornamental separators", () => {
  for (const dir of ["src/app","src/components"]) {
    for (const file of readdirSync(dir,{recursive:true})) {
      if (file.includes("sync-conflict") || !/\.tsx$|^(ro|uk)\.ts$/.test(file)) continue;
      const source = readFileSync(dir + "/" + file, "utf8");
      assert.doesNotMatch(source, /[\u00b7\u2022]/u, file);
    }
  }
});

test("signs of running work keep the status colour, not the colour of the theme, which can be red", () => {
  const css = readFileSync("src/app/styles.css", "utf8");
  for (const start of [".sess-working {", ".working .dots3 i {", ".job-icon[data-status=running] {", ".run-jobs button[data-status=running] {", ".run-steps li + li[data-state=running]::before {"]) {
    const from = css.indexOf(start);
    assert.ok(from >= 0, start);
    const rule = css.slice(from, css.indexOf("}", from));
    assert.match(rule, /var\(--success\)/, start);
    assert.doesNotMatch(rule, /--primary/, start);
  }
});

test("captions of a reply do not name OpenCode, which runs the models of every provider", () => {
  const keys = ["enginePrepare", "engineLaunch", "engineInit", "engineSession", "engineRetry", "engineTimeout", "engineDisconnected", "localReplyError", "freeLimit", "profileRateLimit"];
  const source = ["i18n.tsx", "ro.ts", "uk.ts"].map(file => readFileSync("src/app/" + file, "utf8")).join("\n");
  for (const key of keys) {
    const texts = [...source.matchAll(new RegExp(`^  ${key}: "(.*)",\\r?$`, "gm"))].map(m => m[1]);
    assert.equal(texts.length, 4, key);
    for (const text of texts) assert.doesNotMatch(text, /OpenCode/, key);
  }
});
