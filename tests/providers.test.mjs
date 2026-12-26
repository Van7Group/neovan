import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { build } from "esbuild";

const { outputFiles } = await build({ stdin: { contents: 'export * from "./src/app/providerList"; export * from "./src/app/ratings"; export * from "./src/app/prices"', resolveDir: process.cwd() },
  bundle: true, write: false, format: "esm" });
const { byProvider, restProviders, defaultLocalModel, PROVIDER_LIST, FREE_PROVIDERS, findProviders, freeModel, providerInfo, teamModels, priceOf, freeOf, dollars } =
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
test("one list has every provider that is not connected, once, with free offers first", () => {
  const rest = restProviders(["groq", "openai"]), free = FREE_PROVIDERS.filter(p => p.id !== "groq").length;
  assert.equal(new Set(rest.map(p => p.id)).size, rest.length);
  assert.equal(rest.length, PROVIDER_LIST.length - 2);
  assert.ok(rest.slice(0, free).every(p => FREE_PROVIDERS.some(f => f.id === p.id)));
  assert.ok(rest.slice(free).every((p, i, all) => !i || all[i - 1].name.localeCompare(p.name) <= 0));
  assert.ok(findProviders("ai").length > 8);
});
test("every provider has an icon of its own, small and in PNG", () => {
  const files = new Set(readdirSync("public/providers"));
  for (const id of [...PROVIDER_LIST.map(p => p.id), "opencode"]) assert.ok(files.has(id + ".png"), id);
  for (const file of files) {
    if (!file.endsWith(".png")) continue;
    const data = readFileSync("public/providers/" + file);
    assert.equal(data.toString("latin1", 1, 4), "PNG", file);
    assert.ok(data.length < 20_000 && data.readUInt32BE(16) <= 64 && data.readUInt32BE(20) <= 64, file);
  }
});

test("a price label says only what is known", () => {
  const prices = { "deepinfra/a": [0.1, 0.4], "deepinfra/b": [0, 0], "deepinfra/auto": [0, 0], "kilo/x:free": [0, 0], "kilo/y": [1, 2], "gitlab/x": [0, 0],
    "zai-coding-plan/glm": [0, 0], "groq/openai/gpt-oss-120b": [0.1, 0.5], "openrouter/z:free": [0.2, 0.2], "google/gemma-4-31b-it": [0, 0], "google/gemini-3.8-flash": [0.75, 3.75] };
  const kind = id => priceOf(id, prices).kind;
  for (const [id, want, auto] of [["deepinfra/a", "paid", false], ["deepinfra/b", "zero", undefined], ["deepinfra/auto", "unknown", false], ["kilo/x:free", "free", true],
    ["gitlab/x", "unknown", false], ["zai-coding-plan/glm", "plan", false], ["groq/openai/gpt-oss-120b", "quota", true], ["openrouter/z:free", "paid", false],
    ["google/gemma-4-31b-it", "free", true], ["google/gemini-3.8-flash", "quota", true], ["opencode/muse-ember-1.1-free", "free", true], ["lmstudio/any", "free", true],
    ["my-demo.org/a", "unknown", false]]) {
    assert.equal(kind(id), want, id);
    assert.equal(freeOf(priceOf(id, prices)), auto, id);
  }
  assert.deepEqual([0.15, 2, 0.005, 12.5, 0.1, 120, 0].map(dollars), ["$0.15", "$2", "$0.005", "$12.5", "$0.1", "$120", "$0"]);
});
