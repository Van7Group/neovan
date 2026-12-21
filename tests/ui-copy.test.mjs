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
