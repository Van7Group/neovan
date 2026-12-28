// In-memory bundle of the same modules as the desktop app, with no native calls.
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { build } from "esbuild";

const { outputFiles } = await build({
  stdin: { contents: 'export * from "./src/app/provider"; export * from "./src/app/providerStore"', resolveDir: process.cwd() },
  bundle: true, write: false, format: "esm", external: ["@tauri-apps/*"],
});
const { effortOptions, validEndpoint, ProviderStore, readCatalog, readRate, retryAt, chatModels, CATALOG } =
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
const legacy = "neovan.keys.opencode.v1";
const saved = "neovan.keys.direct.v1";
const routed = {data:[{id:"a/b"}]};
const direct = record => ({provider:"openrouter", ...record});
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
  globalThis.localStorage = { getItem: key => memory.get(key), setItem: (k, v) => memory.set(k, v), removeItem: k => memory.delete(k) };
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
  memory.set(saved,JSON.stringify([direct({id:"example",secret:"fixture",requests:7,cost:2,allowance:3})]));
  store = new ProviderStore();
  assert.equal(rows()[0].record.requests,7);
  assert.equal("cost" in rows()[0].record,false);
  assert.equal("allowance" in JSON.parse(memory.get(saved))[0],false);
});

test("legacy settings migrate, a valid catalog restores access, denied listings clear stale entries", async () => {
  memory.set(saved,JSON.stringify([direct({secret:"fixture",addedAt:1,disabled:true,requests:9,cooldownUntil:0})]));
  store = new ProviderStore();
  const id = rows()[0].record.id;
  assert.ok(id);
  assert.equal(new ProviderStore().snapshot().connections[0].record.id,id);
  globalThis.fetch = async () => Response.json(routed);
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
  globalThis.fetch = async () => Response.json({data:[{id:"a/b"},{id:"c/d"}]});
  assert.ok(store.add("fixture","openrouter"));
  assert.equal(store.add("fixture","openrouter"), false);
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
  store.add("first","openrouter");
  store.remove(rows()[0].record.id);
  globalThis.fetch = async () => Response.json({data:[{id:"x/second"}]});
  store.add("second","openrouter");
  done(Response.json(routed));
  await wait();
  assert.equal(rows().length,1);
  assert.equal(rows()[0].models[0].id,"x/second");
  assert.equal(JSON.parse(memory.get(saved)).length,1);
});

test("429 on one key rotates the same turn to the next key", async () => {
  const seen = [];
  globalThis.fetch = async (url, init) => {
    if (url === CATALOG) return Response.json(catalog);
    const auth = init.headers.Authorization;
    seen.push(auth);
    if (auth === "Bearer fixture-0") {
      return Response.json({error:{code:"RateLimit.FreeUsageLimitError"}},{status:429});
    }
    return reply();
  };
  for (let i=0;i<7;i++) store.add("fixture-" + i);
  await wait();
  const value = rows()[0].models[0].value;
  assert.equal(await store.chat("s",value,"",[],()=>{}),"ok");
  assert.deepEqual(seen,["Bearer fixture-0","Bearer fixture-1"]);
  assert.equal(rows()[0].record.limited,1);
  assert.equal(rows()[0].record.messages,1);
  assert.equal(rows()[1].record.successes,1);
  assert.equal(rows()[1].record.messages ?? 0,0);
  assert.deepEqual(chatModels(rows(),Date.now()).map(m=>m.ready),[6,7]);
});

test("a key removed while another one is tried is not used any more", async () => {
  const seen = [];
  globalThis.fetch = async (url, init) => {
    if (url === CATALOG) return Response.json(catalog);
    seen.push(init.headers.Authorization);
    if (seen.length > 1) return reply();
    store.remove(rows()[1].record.id);
    return Response.json({error:{code:"RateLimit.FreeUsageLimitError"}},{status:429});
  };
  for (let i=0;i<3;i++) store.add("fixture-" + i);
  await wait();
  assert.equal(await store.chat("s",rows()[0].models[0].value,"",[],()=>{}),"ok");
  assert.deepEqual(seen,["Bearer fixture-0","Bearer fixture-2"]);
});

test("429 on every key ends with the earliest limit, one attempt per key", async () => {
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
  assert.equal(posts,7);
  assert.deepEqual(chatModels(rows(),Date.now()).map(m=>m.ready),[0,7]);
  assert.ok(chatModels([rows()[0]],Date.now())[0].pause.until <= result.until);
});

for (const status of [401,403,503]) test("rotates through every key on HTTP " + status + ", then returns it", async () => {
  let posts = 0;
  globalThis.fetch = async url => {
    if (url === CATALOG) return Response.json(catalog);
    posts++;
    return new Response(null,{status});
  };
  for (let i=0;i<7;i++) store.add("fixture-" + i);
  await wait();
  assert.equal(await store.chat("s",rows()[0].models[0].value,"",[],()=>{}),status);
  assert.equal(posts,7);
  assert.equal(rows()[0].record.disabled,status===401);
  assert.equal(rows()[0].record.cooldownUntil > Date.now(),status===503);
});

test("a refused request keeps its reason and does not spend the other keys", async () => {
  let posts = 0, status = 400;
  globalThis.fetch = async url => {
    if (url === CATALOG) return Response.json(catalog);
    posts++;
    return Response.json({ error: { message: "`reasoning_format` is not supported with this model, private" } }, { status });
  };
  for (let i=0;i<3;i++) store.add("fixture-" + i);
  await wait();
  const value = rows()[0].models[0].value;
  assert.equal(await store.chat("s",value,"",[],()=>{}),"refused:400:parameter");
  assert.equal(posts,1);
  // No money on one account says nothing about the next one.
  posts = 0; status = 402;
  assert.equal(await store.chat("s",value,"",[],()=>{}),"refused:402:credit");
  assert.equal(posts,3);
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

test("two chats run at once and stopping one leaves the other alone", async () => {
  let calls = 0;
  globalThis.fetch = async (url, init) => {
    if (url === CATALOG) return Response.json(catalog);
    if (++calls > 1) return reply();
    return new Promise((_, reject) => {
      init.signal.addEventListener("abort", () => reject(init.signal.reason), { once: true });
    });
  };
  store.add("first"); store.add("second"); await wait();
  const value = rows()[0].models[0].value;
  const pendingA = store.chat("a", value, "", [], () => {});
  assert.equal(await store.chat("b", value, "", [], () => {}), "ok");
  assert.equal(await store.chat("a", value, "", [], () => {}), "unavailable");
  store.stopChat("a");
  assert.equal(await pendingA, "cancelled");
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

test("OpenAI, Groq and OpenRouter isolate catalogs, credentials, requests and effort", async () => {
  const targets = [
    ["openai", "https://api.openai.com/v1", "/responses", "gpt-5.4", "XHigh"],
    ["groq", "https://api.groq.com/openai/v1", "/chat/completions", "openai/gpt-oss-20b", "Low"],
    ["openrouter", "https://openrouter.ai/api/v1", "/chat/completions", "openai/gpt-oss-20b", "High"],
  ];
  const calls = [];
  globalThis.fetch = async (url, init) => {
    calls.push({url, headers:init.headers, body:init.body && JSON.parse(init.body), redirect:init.redirect});
    const target = targets.find(([,base])=>url.startsWith(base + "/"));
    if (url.endsWith("/models")) return Response.json({data:[{
      id:target[3], base_url:"https://attacker.invalid", reasoning:{supported_efforts:["high"]},
    }]});
    if (url.endsWith("/responses")) return Response.json({
      status:"completed", output:[{type:"message",content:[{type:"output_text",text:"ok"}]}],
    });
    return reply();
  };
  for (const [provider] of targets) store.add("fixture-" + provider, provider);
  await wait();
  assert.equal(calls.length,3);
  assert.equal(memory.get(legacy), undefined, "older OpenCode-only builds must not see third-party keys");
  const options = chatModels(rows(),Date.now());
  assert.equal(options.length,3);
  assert.equal(new Set(options.map(m=>m.value)).size,3);
  for (const [provider, base, path, id, effort] of targets) {
    const m = options.find(m => m.provider===provider);
    const get = calls.find(c => c.url===base+"/models");
    assert.equal(get.headers.Authorization,"Bearer fixture-"+provider);
    assert.equal(get.redirect,"error");
    assert.equal(await store.chat("test",m.value,"",[],()=>{},true, effort),"ok");
    const post = calls.at(-1);
    assert.equal(post.url,base+path);
    assert.equal(post.redirect,"error");
    assert.equal(post.body.model,id);
    assert.equal(post.headers.Authorization,"Bearer fixture-"+provider);
    assert.equal(post.headers["x-opencode-session"],undefined);
    if (provider === "groq") assert.equal(post.body.reasoning_effort,"low");
    else assert.equal(post.body.reasoning.effort,effort.toLowerCase());
    assert.equal(await store.chat("test",m.value,"",[],()=>{},true,"Unsupported"),"ok");
    assert.equal(calls.at(-1).body.reasoning,undefined);
    assert.equal(calls.at(-1).body.reasoning_effort,undefined);
  }
  assert.equal(await store.chat("test",options.find(m=>m.provider==="groq").value,rows()[2].record.id,[],()=>{}),"unavailable");
  assert.deepEqual(new ProviderStore().snapshot().connections.map(c=>c.record.provider),targets.map(t=>t[0]));
});

test("unknown or cross-provider endpoints are denied and non-chat models are not routable", () => {
  assert.equal(validEndpoint("https://openrouter.ai/api/v1/models", "openai"),false);
  assert.equal(validEndpoint("https://api.openai.com/v1/models", "opencode"),false);
  assert.equal(validEndpoint("https://api.groq.com/openai/v1/models?q=1", "groq"),false);
  assert.equal(validEndpoint("https://api.groq.com/openai/v1/models", "unknown"),false);
  assert.equal(validEndpoint("https://api.groq.com.evil.invalid/openai/v1/models","groq"),false);
  assert.equal(store.add("fixture","other"),false);
  memory.set(saved,JSON.stringify([{secret:"fixture",provider:"other"}]));
  assert.equal(new ProviderStore().snapshot().connections.length,0);
  // Direct OpenCode keys from earlier builds are dropped, never loaded.
  memory.set(legacy,JSON.stringify([{secret:"fixture"}]));
  memory.set("neovan.keys.opencode.ptr","3");
  memory.set(saved,JSON.stringify([{secret:"fixture",provider:"opencode"}]));
  assert.equal(new ProviderStore().snapshot().connections.length,0);
  assert.equal(memory.has(legacy),false);
  assert.equal(memory.has("neovan.keys.opencode.ptr"),false);
  for (const [provider,model] of [
    ["openai",{id:"text-embedding-3-small"}], ["openai",{id:"gpt-4o-transcribe"}],
    ["groq",{id:"whisper-large-v3"}], ["openrouter",{id:"some/image",architecture:{output_modalities:["image"]}}],
  ]) assert.equal(readCatalog({data:[model]},provider)[0].route,undefined);
});

test("effort levels depend on model, protocol, provider and advertised capabilities", () => {
  const levels = (provider,id,extra={})=>effortOptions(readCatalog({data:[{id,...extra}]},provider)[0]);
  assert.deepEqual(effortOptions(),["Auto"]);
  assert.deepEqual(levels("openai","gpt-5.4"),["Auto","None","Low","Medium","High","XHigh"]);
  assert.deepEqual(levels("openai","gpt-4o"),["Auto"]);
  assert.deepEqual(levels("groq","openai/gpt-oss-120b"),["Auto","Low","Medium","High"]);
  assert.deepEqual(levels("openrouter","a/b",{reasoning:{supported_efforts:["low","high","unknown"]}}),["Auto","Low","High"]);
  assert.deepEqual(levels("openrouter","a/b",{reasoning:{supported_efforts:null,mandatory:true}}),["Auto","Minimal","Low","Medium","High","XHigh","Max"]);
  assert.deepEqual(levels("openrouter","a/b"),["Auto"]);
  assert.deepEqual(effortOptions(readCatalog({opencode:list(standard,"gpt-5")})[0]),["Auto","Minimal","Low","Medium","High"]);
  assert.equal(readCatalog({data:[{id:"llama",context_window:8192}]},"groq")[0].context,8192);
  assert.equal(readCatalog({data:[{id:"a/b",context_length:131072}]},"openrouter")[0].context,131072);
});

test("an old pause is kept when it is not clear which model it was for", async () => {
  const until = Date.now() + 600_000;
  for (const [lastModel, kept] of [["Gone model", true], [undefined, false]]) {
    globalThis.fetch = async () => Response.json(routed);
    const name = lastModel ?? "a/b";
    memory.set(saved, JSON.stringify([direct({ id: "old", secret: "fixture", lastStatus: 429, lastModel: name, cooldownUntil: until })]));
    store = new ProviderStore();
    store.refresh(); await wait();
    const { record } = rows()[0];
    assert.equal(record.cooldownUntil, kept ? until : 0);
    assert.equal(Object.keys(record.modelPauses ?? {}).length, kept ? 0 : 1);
  }
});
