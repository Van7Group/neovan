// In-memory bundle of the same modules as the desktop app, with no native calls.
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { build } from "esbuild";

const { outputFiles } = await build({
  stdin: { contents: 'export * from "./src/app/provider"; export * from "./src/app/providerStore"', resolveDir: process.cwd() },
  bundle: true, write: false, format: "esm", external: ["@tauri-apps/*"],
});
const { ProviderStore, readCatalog, readRate, retryAt, chatModels, CATALOG } =
  await import("data:text/javascript;base64," + Buffer.from(outputFiles[0].contents).toString("base64"));

const base = "https://opencode.ai/inference/";
const standard = base + "openai/v1";
const go = base + "go/openai/v1";
const list = (base_url, id = "shared", protocol = "chat-completions") => ({
  models: { [id]: { id, type: "chat", api: { [protocol]: { base_url } } } },
});
const catalog = { opencode: list(standard), "opencode-go": list(go) };
const time = Date.parse("2030-01-01T00:00Z");
const memory = new Map();
const saved = "neovan.keys.opencode.v1";
let store;
const rows = () => store.snapshot().connections;
const wait = async () => {
  for (let i = 0; i < 30; i++) {
    if (!rows().some(c => c.refreshing)) return;
    await new Promise(resolve => setImmediate(resolve));
  }
  throw Error("Refresh stuck");
};
const reply = () => Response.json({
  choices: [{ message: { content: "ok" } }], usage: { prompt_tokens: 4, completion_tokens: 5, cost: 0.1 },
}, { headers: { "x-ratelimit-remaining-requests": "0", "x-ratelimit-limit-requests": "10" } });
beforeEach(() => {
  memory.clear();
  globalThis.localStorage = { getItem: key => memory.get(key), setItem: (k, v) => memory.set(k, v) };
  globalThis.fetch = async () => { throw Error("Unexpected request"); };
  store = new ProviderStore();
});

test("catalog keeps all entries but permits only known chat protocols on trusted routes", () => {
  const [a,b] = readCatalog(catalog);
  assert.notEqual(a.value, b.value);
  assert.equal(a.id, b.id);
  assert.equal(readCatalog({opencode:list(standard + ".other")})[0].route, undefined);
  assert.equal(readCatalog({opencode:list(standard, "demo-free")})[0].route.base, standard);
  assert.equal(readCatalog({opencode:list(go)})[0].route, undefined);
  assert.equal(readCatalog({opencode:{models:{x:{type:"image"}}}})[0].kind, "image");
  const custom = base + "custom/conn_demo";
  assert.equal(readCatalog({"console-1":list(custom, "a", "responses")})[0].route.base, custom);
  assert.equal(readCatalog({"console-1":list(custom + "/../x")})[0].route, undefined);
  assert.throws(() => readCatalog({ error: "bad" }));
  assert.deepEqual(readCatalog({}), []);
});

test("availability uses the key cooldown and keeps providers separate", () => {
  const c = {record:{disabled:false,cooldownUntil:time+5000}, models:readCatalog(catalog)};
  assert.deepEqual(chatModels([c],time).map(m=>m.ready),[0,0]);
  assert.deepEqual(chatModels([c],time+5000).map(m=>m.ready),[1,1]);
});

test("rate headers preserve zero, retry seconds and dates", () => {
  assert.equal(readRate(new Headers(), "tokens", time), undefined);
  const h = new Headers({"x-ratelimit-remaining-tokens":"0","x-ratelimit-reset-tokens":"2m3.5s"});
  assert.equal(readRate(h, "tokens", time).resetsAt, time + 123500);
  assert.equal(retryAt("5",time), time+5000);
  assert.equal(retryAt(new Date(time+30000).toUTCString(),time),time+30000);
  assert.equal(retryAt(null,time),time+60000);
});

test("migration removes previously saved billing fields without losing request counts", () => {
  memory.set(saved,JSON.stringify([{id:"example",secret:"fixture",requests:7,cost:2,allowance:3}]));
  store = new ProviderStore();
  assert.equal(rows()[0].record.requests,7);
  assert.equal("cost" in rows()[0].record,false);
  assert.equal("allowance" in JSON.parse(memory.get(saved))[0],false);
});

test("legacy settings migrate, a valid catalog restores access, denied listings clear stale entries", async () => {
  memory.set(saved,JSON.stringify([{secret:"fixture",addedAt:1,disabled:true,requests:9,cooldownUntil:0}]));
  store = new ProviderStore();
  const id = rows()[0].record.id;
  assert.ok(id);
  assert.equal(new ProviderStore().snapshot().connections[0].record.id,id);
  globalThis.fetch = async () => Response.json({opencode:list(standard)});
  store.refresh(); await wait();
  assert.equal(rows()[0].record.disabled,false);
  assert.equal(rows()[0].record.requests,9);
  globalThis.fetch = async () => new Response(null,{status:403});
  store.refresh(); await wait();
  assert.equal(rows()[0].catalogError,403);
  assert.equal(rows()[0].models,undefined);
  assert.equal(rows()[0].record.disabled,false);
  globalThis.fetch = async () => new Response(null,{status:401});
  store.refresh(); await wait();
  assert.equal(rows()[0].record.disabled,true);
});

test("catalog checks do not count as chat attempts and retain data on network failures", async () => {
  globalThis.fetch = async () => Response.json(catalog);
  assert.ok(store.add("fixture"));
  assert.equal(store.add("fixture"), false);
  await wait();
  globalThis.fetch = async () => { throw Error("offline"); };
  store.refresh(); await wait();
  assert.equal(rows()[0].models.length,2);
  assert.equal(rows()[0].catalogError,0);
  assert.equal(rows()[0].record.requests,0);
  assert.equal(JSON.parse(memory.get(saved))[0].models,undefined);
});

test("deletion while catalog is in flight never restores an old key", async () => {
  let done;
  globalThis.fetch = () => new Promise(resolve => { done = resolve; });
  store.add("first");
  store.remove(rows()[0].record.id);
  globalThis.fetch = async () => Response.json({opencode:list(standard, "second")});
  store.add("second");
  done(Response.json(catalog));
  await wait();
  assert.equal(rows().length,1);
  assert.equal(rows()[0].models[0].id,"second");
  assert.equal(JSON.parse(memory.get(saved)).length,1);
});

test("Auto stops on a client restriction across seven keys, isolates routes and restores the pause", async () => {
  let posts = 0;
  globalThis.fetch = async url => {
    if (url === CATALOG) return Response.json(catalog);
    posts++;
    return posts === 1 ? Response.json({error:{name:"RateLimit.FreeUsageLimitError",message:"Free models work in OpenCode (https://opencode.ai)"}},
      {status:429,headers:{"retry-after":"3600"}}) : reply();
  };
  for (let i = 0; i < 7; i++) store.add("fixture-" + i);
  await wait();
  const [a,b] = rows()[0].models;
  const send = (value, id = "") => store.chat("s", value, id, [], () => {});
  const pause = await send(a.value);
  assert.equal(pause.clientHint,true);
  assert.ok(pause.until > Date.now() + 3500000);
  store = new ProviderStore();
  store.refresh();
  await wait();
  assert.deepEqual(await send(a.value),pause);
  assert.deepEqual(await send(a.value,rows()[0].record.id),pause);
  assert.equal(posts,1);
  assert.deepEqual(rows().map(c=>c.record.requests),[1,0,0,0,0,0,0]);
  assert.equal(rows()[0].record.limited,1);
  assert.equal(rows()[0].record.cooldownUntil,0);
  assert.deepEqual(chatModels(rows(),Date.now()).map(m=>m.ready),[0,7]);
  assert.deepEqual(chatModels(rows(),pause.until).map(m=>m.ready),[7,7]);
  assert.equal(await send(b.value,rows()[0].record.id),"ok");
  const r = new ProviderStore().snapshot().connections[0].record;
  assert.deepEqual([r.messages,r.requests,r.input,r.output,r.requestRate.remaining,r.successes],[2,2,4,5,0,1]);
  assert.equal(r.modelPauses[a.value].until,pause.until);
});

test("ordinary 429 leaves six other keys available without replaying the message", async () => {
  let posts = 0;
  globalThis.fetch = async url => {
    if (url === CATALOG) return Response.json(catalog);
    posts++;
    return Response.json({error:{code:"RateLimit.FreeUsageLimitError"}},{status:429});
  };
  for (let i=0;i<7;i++) store.add("fixture-" + i);
  await wait();
  const value = rows()[0].models[0].value;
  const result = await store.chat("s",value,"",[],()=>{});
  assert.equal(result.free,true);
  assert.equal(result.clientHint,false);
  assert.equal(posts,1);
  assert.deepEqual(chatModels(rows(),Date.now()).map(m=>m.ready),[6,7]);
  assert.equal(chatModels([rows()[0]],Date.now())[0].pause.until,result.until);
});

for (const status of [401,403,503]) test("single attempt on HTTP " + status, async () => {
  let posts = 0;
  globalThis.fetch = async url => {
    if (url === CATALOG) return Response.json(catalog);
    posts++;
    return new Response(null,{status});
  };
  for (let i=0;i<7;i++) store.add("fixture-" + i);
  await wait();
  assert.equal(await store.chat("s",rows()[0].models[0].value,"",[],()=>{}),status);
  assert.equal(posts,1);
  assert.equal(rows()[0].record.disabled,status===401);
  assert.equal(rows()[0].record.cooldownUntil > Date.now(),status===503);
});

test("agent steps count as separate attempts but one message for the first key", async () => {
  globalThis.fetch = async url => url===CATALOG ? Response.json(catalog) : reply();
  store.add("a"); store.add("b");
  await wait();
  for (const first of [true,false]) {
    assert.equal(await store.chat("s",rows()[0].models[0].value,"",[],()=>{},first),"ok");
  }
  assert.deepEqual(rows().map(c=>[c.record.messages,c.record.requests]),[[1,1],[0,1]]);
});

test("legacy 429 migrates only to the unique matching model", async () => {
  memory.set(saved,JSON.stringify([{id:"id",secret:"fixture",requests:7,lastStatus:429,
    cooldownUntil:Date.now()+60000,lastModel:"shared"}]));
  store = new ProviderStore();
  globalThis.fetch = async () => Response.json({opencode:{models:{
    ...list(standard).models,...list(standard,"other").models,
  }}});
  store.refresh();
  await wait();
  assert.deepEqual(chatModels(rows(),Date.now()).map(m=>[m.id,m.ready]),[["other",1],["shared",0]]);
  assert.equal(rows()[0].record.requests,7);
  assert.equal(rows()[0].record.messages,undefined);
});

test("discovery and chat only call catalog and chat endpoints, honoring the selected key", async () => {
  const calls = [];
  globalThis.fetch = async url => {
    calls.push(url);
    return url === CATALOG ? Response.json(catalog) : reply();
  };
  store.add("first"); store.add("second"); await wait();
  const m = rows()[0].models.find(m=>m.provider==="opencode-go");
  assert.equal(await store.chat("session",m.value,rows()[1].record.id,[],()=>{}),"ok");
  await wait();
  assert.deepEqual(calls,[CATALOG,CATALOG,go+"/chat/completions"]);
  assert.deepEqual(rows().map(c=>c.record.requests),[0,1]);
  assert.equal("cost" in rows()[1].record,false);
});

test("interrupted response is not replayed and late stats do not overwrite settings", async () => {
  let done;
  globalThis.fetch = async url => url === CATALOG ? Response.json({opencode:list(standard)}) : new Promise(resolve => {done=resolve;});
  store.add("first"); store.add("second"); await wait();
  const pending = store.chat("s",rows()[0].models[0].value,"",[],()=>{});
  store.add("third");
  done(new Response("data: {}\n\n"));
  assert.equal(await pending,"interrupted");
  assert.deepEqual(rows().map(c=>c.record.requests),[1,0,0]);
  assert.equal(rows()[0].record.failures,1);
});

test("stopping before headers doesn't trigger a retry, a cooldown or a duplicate send", async () => {
  let calls = 0;
  let firstSignal;
  globalThis.fetch = async (url, init) => {
    if (url === CATALOG) return Response.json(catalog);
    if (++calls > 1) return reply();
    firstSignal = init.signal;
    return new Promise((_, reject) => {
      init.signal.addEventListener("abort", () => reject(init.signal.reason), { once: true });
    });
  };
  store.add("first"); store.add("second"); await wait();
  const value = rows()[0].models[0].value;
  const id = rows()[0].record.id;
  const pending = store.chat("s", value, "", [], () => {});
  assert.equal(await store.chat("s", value, "", [], () => {}), "unavailable");
  store.cancel();
  store.cancel();
  assert.equal(firstSignal.aborted, true);
  assert.equal(await pending, "cancelled");
  assert.equal(calls, 1);
  assert.deepEqual(rows().map(c => c.record.requests), [1, 0]);
  const record = rows()[0].record;
  assert.equal(record.cooldownUntil, 0);
  assert.equal(record.disabled, false);
  assert.equal(record.failures ?? 0, 0);
  assert.equal(record.successes ?? 0, 0);
  assert.equal(await store.chat("s", value, id, [], () => {}), "ok");
  assert.equal(calls, 2);
});

test("stopping mid-stream keeps the partial reply and ignores buffered events", async () => {
  const replies = [];
  const encode = text => 'data: ' + JSON.stringify({choices:[{delta:{content:text}}]}) + '\n\n';
  let calls = 0;
  globalThis.fetch = async (url, init) => {
    if (url === CATALOG) return Response.json(catalog);
    calls++;
    return new Response(new ReadableStream({
      start(controller) {
        controller.enqueue(new TextEncoder().encode(encode("first") + encode("second")));
        init.signal.addEventListener("abort", () => controller.error(init.signal.reason), { once: true });
      },
    }));
  };
  store.add("first"); store.add("second"); await wait();
  const result = await store.chat("s", rows()[0].models[0].value, "", [], text => {
    replies.push(text);
    store.cancel();
  });
  assert.equal(result, "cancelled");
  assert.deepEqual(replies, ["first"]);
  assert.equal(calls, 1);
  assert.equal(rows()[0].record.failures ?? 0, 0);
  assert.equal(rows()[0].record.cooldownUntil, 0);
});

test("a late 429 after removing the active key can't block or retry on another key", async () => {
  let respond;
  let calls = 0;
  globalThis.fetch = async url => {
    if (url === CATALOG) return Response.json(catalog);
    if (++calls > 1) return reply();
    return new Promise(resolve => { respond = resolve; });
  };
  store.add("first"); store.add("second"); await wait();
  const pending = store.chat("s", rows()[0].models[0].value, "", [], () => {});
  store.remove(rows()[0].record.id);
  respond(new Response(null, { status: 429 }));
  assert.equal(await pending, "cancelled");
  assert.equal(calls, 1);
  assert.equal(rows().length, 1);
  assert.equal(rows()[0].record.requests, 0);
});
