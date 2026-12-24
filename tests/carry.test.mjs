import assert from "node:assert/strict";
import { test } from "node:test";
import { carrier, recentImages, wasCut } from "../src/app/carry.ts";
import { profileCandidates, withCandidates } from "../src/app/fallback.ts";

const history = [{ role: "system", content: "s" }, { role: "user", content: "fix it" }];
const pause = partial => ({ name: "m", until: Date.now() + 60_000, free: true, ...(partial && { partial }) });

test("work cut by a limit goes on elsewhere and keeps what was done", async () => {
  const shown = [], asked = [];
  const carry = carrier(history, text => shown.push(text));
  const result = await withCandidates(profileCandidates(["m"], [1, 2, 3]), new Map(), () => false, ({ profile }) => carry(async (turns, onText) => {
    asked.push(turns.at(-1).content);
    if (profile === 1) { onText("Looked.\n✓ a.ts\n"); return pause(true); }
    if (profile === 2) return "unavailable";
    onText("Fixed."); return "ok";
  }));
  assert.equal(result, "ok");
  assert.equal(asked[0], "fix it");
  assert.match(asked[2], /^fix it\n\n\[.*cut off[\s\S]*✓ a\.ts/);
  assert.equal(shown.at(-1), "Looked.\n✓ a.ts\n\n\nFixed.");
  assert.equal(history[1].content, "fix it");
});

test("a stalled model moves on, and a limit before any work replays the request as it was", async () => {
  assert.equal(wasCut("stalled"), true);
  assert.equal(wasCut(pause()), false);
  const used = [];
  assert.equal(await withCandidates(profileCandidates(["m"], [1, 2]), new Map(), () => false,
    async ({ profile }) => { used.push(profile); return "stalled"; }), "stalled");
  assert.deepEqual(used, [1, 2]);
  // Waiting an hour for a limit makes no sense while another route only stalled.
  assert.equal(await withCandidates(profileCandidates(["m"], [1, 2]), new Map(), () => false,
    async ({ profile }) => profile === 1 ? pause() : "stalled"), "stalled");
  const asked = [], carry = carrier(history, () => {});
  for (const outcome of [pause(), "ok"]) await carry(async turns => { asked.push(turns.at(-1).content); return outcome; });
  assert.deepEqual(asked, ["fix it", "fix it"]);
});

test("pictures of earlier messages are still sent, the last four at most", () => {
  const image = n => ({ mediaType: "image/png", data: String(n) });
  const turns = [{ role: "user", content: "a", images: [image(1), image(2), image(3)] }, { role: "assistant", content: "b" }, { role: "user", content: "c", images: [image(4), image(5)] }];
  assert.deepEqual(recentImages(turns).map(i => i.data), ["2", "3", "4", "5"]);
  assert.deepEqual(recentImages(history), []);
});
