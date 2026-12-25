import { test } from "node:test";
import assert from "node:assert/strict";
import { build } from "esbuild";

const { outputFiles } = await build({ stdin: { contents: 'export * from "./src/app/providerList"; export * from "./src/app/ratings"', resolveDir: process.cwd() },
  bundle: true, write: false, format: "esm" });
const { byProvider, otherProviders, defaultLocalModel, PROVIDER_LIST, FREE_PROVIDERS, findProviders, freeModel, providerInfo, teamModels } =
  await import("data:text/javascript;base64," + Buffer.from(outputFiles[0].contents).toString("base64"));

test("missing local choices do not select a paid model from the top of the catalog", () => {
  const paid = {id:"example/paid",value:"paid",free:false};
  const unknown = {id:"example/unknown",value:"unknown"};
  const free = {id:"example/free",value:"free",free:true};
  const muse = {id:"opencode/muse-ember-1.1-free",value:"muse",free:true};
  assert.equal(defaultLocalModel([paid,unknown], "gone"), "");
  assert.equal(defaultLocalModel([paid,free], "gone"), "free");
  assert.equal(defaultLocalModel([paid,free,muse]), "muse");
  assert.equal(defaultLocalModel([paid,free,muse], "paid"), "paid");
  assert.equal(defaultLocalModel([]), "");
});

test("only models a provider publishes as free are marked free", () => {
  for (const id of ["opencode/muse-ember-1.1-free", "openrouter/recursive/flint-v1.1:free", "openrouter/openrouter/free", "groq/openai/gpt-oss-120b",
    "google/gemini-3.1-flash-lite", "google/gemma-4-31b-it", "zai/glm-4.7-flash", "requesty/google/gemma-4-31b-it", "lmstudio/any"]) assert.equal(freeModel(id), true, id);
  for (const id of ["openrouter/openai/gpt-6", "google/gemini-3.1-pro-preview", "google/gemini-3-flash-image", "zai/glm-5", "cohere/command-a", "vercel/openai/gpt-6",
    "opencode/gpt-6", "requesty/openai/gpt-6", "unknown/model", "groq", ""]) assert.equal(freeModel(id), false, id);
});
test("the catalog covers every checked provider and search puts the exact name first", () => {
  const ids = new Set(PROVIDER_LIST.map(p => p.id));
  assert.ok(ids.size > 300 && ids.size === PROVIDER_LIST.length);
  for (const p of FREE_PROVIDERS) { assert.ok(ids.has(p.id), p.id); assert.match(p.keys + " " + p.source, /^https:\/\/\S+ https:\/\/\S+$/); }
  assert.ok(PROVIDER_LIST.every(p => /^[a-z0-9][a-z0-9_.-]*$/.test(p.id) && (!p.docs || p.docs.startsWith("https://"))));
  assert.equal(findProviders("groq")[0].id, "groq");
  assert.equal(findProviders("mistral")[0].id, "mistral");
  assert.deepEqual(findProviders("  "), []);
  assert.equal(providerInfo("gone").name, "gone");
});
test("automatic team choice never spends money, a manual choice may", () => {
  const paid = { id: "openrouter/openai/gpt-6", name: "GPT 6", value: "p", ready: 1, free: false };
  const muse = { id: "opencode/muse-ember-1.1-free", name: "Muse Ember 1.1 Free", value: "m", ready: 1, free: true };
  const scores = { "gpt-6": 99, "muse-ember-1-1": 37 };
  assert.deepEqual(teamModels([paid, muse], paid, scores), { lead: muse, worker: muse });
  assert.equal(teamModels([paid, muse], muse, scores, { lead: "p" }).lead, paid);
  assert.equal(teamModels([paid], paid, scores).lead, paid);
});

test("models of one provider stand together in the menu, and none is lost", () => {
  const acp = id => ({ id, value: "acp:" + id, provider: "OpenCode ACP" });
  const mixed = [acp("groq/a"), acp("opencode/b"), acp("groq/openai/c"), acp("openrouter/groq/d")];
  assert.deepEqual(byProvider(mixed).map(group => group.map(m => m.id)), [["groq/a", "groq/openai/c"], ["opencode/b"], ["openrouter/groq/d"]]);
  const direct = [{ id: "openai/x", value: "1", provider: "openrouter" }, { id: "google/y", value: "2", provider: "openrouter" }];
  assert.equal(byProvider(direct).length, 1);
  assert.deepEqual(byProvider([]), []);
});
test("the full list adds every provider not shown above it, once and by name", () => {
  const shown = ["groq", ...FREE_PROVIDERS.map(p => p.id)], rest = otherProviders(shown);
  assert.equal(rest.length, PROVIDER_LIST.length - new Set(shown).size);
  assert.ok(rest.every((p, i) => !shown.includes(p.id) && (!i || rest[i - 1].name.localeCompare(p.name) <= 0)));
  assert.ok(findProviders("ai").length > 8);
});
