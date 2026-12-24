import assert from "node:assert/strict";
import { test } from "node:test";
import { decideMode } from "../src/app/automode.ts";
import { healthPrompt, problemCount } from "../src/app/health.ts";

const GB = 1024 ** 3;
const fine = { disks: [{ path: "/", total: 100 * GB, free: 40 * GB, percent: 60, files: 4 }], memory: { total: 8 * GB, free: 4 * GB },
  load: 1, cores: 4, uptime: 90000, failed: [], containers: [], restart: true };

test("a healthy server has no problems, and unknown services are not one", () => {
  assert.equal(problemCount(fine), 0);
  assert.equal(problemCount({ ...fine, failed: null, containers: null }), 0);
});

test("every problem is counted and told to the agent", () => {
  const ill = { ...fine, disks: [{ path: "/", total: 100 * GB, free: 5 * GB, percent: 95, files: 4 }, { path: "/data", total: GB, free: GB / 2, percent: 50, files: 97 }],
    memory: { total: 8 * GB, free: GB / 2 }, load: 9, failed: ["shop.service"], containers: [{ name: "db", state: "restarting" }] };
  assert.equal(problemCount(ill), 6);
  const text = healthPrompt("web-1", ill);
  for (const part of ['"/" is 95% full, 5.0 GB free of 100.0 GB', '"/data" has used 97% of its inodes', "0.5 GB of 8.0 GB memory", "load is 9.0 on 4 cores", '"shop.service" has failed', '"db" is restarting', "Do not restart"]) assert.ok(text.includes(part), part);
});

test("the button starts one agent that may run commands, in every language", () => {
  for (const text of ["Find out what is wrong with the server web-1", "Разобраться с проблемами на сервере web-1", "Розібратися з проблемами на сервері web-1", "Află ce nu merge pe serverul web-1"])
    assert.equal(decideMode(text), "chat", text);
});
