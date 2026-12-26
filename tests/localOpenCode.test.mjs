import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { failureCode, startupProfile, localCatalog, localChat, stopLocal, LEAD_SLOTS, SUGGESTION_SLOT } from "../src/app/localOpenCode.ts";
import { profileCandidates, withCandidates } from "../src/app/fallback.ts";

const model = "opencode/muse-ember-1.1-free";
const history = [{role:"system", content:"direct only"}, {role:"user", content:"hello"}];

function native(invoke) {
  globalThis.window = { __TAURI_INTERNALS__: {
    transformCallback: () => 1,
    invoke(name, args) {
      assert.equal(name, "local_opencode");
      return invoke(args);
    },
  }};
}

test("ACP catalog and chat use no stored provider credentials and stream in order", async () => {
  native(async args => {
    if (args.model) assert.deepEqual(Object.keys(args).sort(), ["model","parent","profile","prompt","stream","turn"]);
    assert.equal(args.profile,0);
    if (!args.model) return [{id:model, name:"Muse"}];
    assert.equal(args.model,model);
    assert.equal(args.prompt,"hello");
    args.stream.onmessage("one");
    args.stream.onmessage(" two");
  });
  const [entry] = await localCatalog();
  assert.equal(entry.value,"acp:" + model);
  const replies = [];
  assert.equal(await localChat(entry.id, history, s => replies.push(s), () => false),"ok");
  assert.deepEqual(replies,["one","one two"]);
});

test("ACP never retries a rejected prompt or forwards the direct provider system prompt", async () => {
  const prompts = [];
  native(async args => { prompts.push(args.prompt); throw Error("private"); });
  const turns = [...history, { role:"assistant", content:"ok" }, { role:"user", content:"again" }];
  // Rejected before anything ran: one submit only, reported as skippable so
  // the caller may move this same prompt to another profile.
  assert.equal(await localChat(model,turns,()=>{},()=>false),"unavailable");
  assert.equal(prompts.length,1);
  assert.doesNotMatch(prompts[0],/direct only/);
  assert.match(prompts[0],/again/);
});

test("ACP cancellation ignores late text and calls the native stop command", async () => {
  let rendered = false;
  native(async args => { args.stream.onmessage("late"); });
  assert.equal(await localChat(model,history,()=>{rendered=true},()=>true),"cancelled");
  assert.equal(rendered,false);
  let command;
  window.__TAURI_INTERNALS__.invoke = async name => { command = name; };
  stopLocal();
  assert.equal(command,"stop_opencode");
});

test("explicit profile change keeps visible dialogue and sends nothing during discovery", async () => {
  const calls = [];
  native(async ({profile, prompt}) => {
    calls.push({profile, prompt});
    return [{id:model, name:"Muse"}];
  });
  const turns = [...history,{role:"assistant",content:"first reply"},{role:"user",content:"continue"}];
  await localChat(model,history,()=>{},()=>false,2);
  await localCatalog(4);
  assert.deepEqual(calls,[{profile:2,prompt:"hello"},{profile:4,prompt:null}]);
  await localChat(model,turns,()=>{},()=>false,4);
  assert.equal(calls[2].profile,4);
  assert.deepEqual(JSON.parse(calls[2].prompt.split("\n")[1]),turns.slice(1));
});

test("ACP sends only new text while live, restores once after idle, and isolates chats", async () => {
  const calls = [];
  native(async args => {
    calls.push(args);
    if (calls.length === 3) throw "restore";
    args.stream.onmessage("ok");
  });
  const turns = [...history];
  const send = async chat => {
    assert.equal(await localChat(model,turns,()=>{},()=>false,2,chat),"ok");
    turns.push({role:"assistant",content:"ok"},{role:"user",content:"question " + turns.length});
  };
  await send("A");
  await send("A");
  assert.equal(calls[1].parent,calls[0].turn);
  assert.equal(calls[1].prompt,"question 2");
  await send("A");
  assert.equal(calls[2].parent,calls[1].turn);
  assert.equal(calls[3].parent,null);
  assert.notEqual(calls[3].stream,calls[2].stream);
  assert.match(calls[3].prompt,/hello/);
  await send("B");
  assert.equal(calls[4].parent,null);
  await send("A");
  // Another chat in between no longer breaks this chat's live session.
  assert.equal(calls[5].parent,calls[3].turn);
  assert.match(calls[5].prompt,/^question \d+$/);
});

test("a lead slot reaches the native command and its permission answers", async () => {
  const calls = [], decisions = [];
  window.__TAURI_INTERNALS__.invoke = async (name,args) => {
    if (name === "answer_opencode") { decisions.push(args); return; }
    calls.push(args);
    args.stream.onmessage({permission:7,tool:{kind:"read",rawInput:{path:"a.ts"},toolCallId:"t"}});
    await new Promise(r=>setImmediate(r));
    args.stream.onmessage("done");
  };
  const project = {root:"D:/fixture",mode:"Plan",approve:async()=>true,refresh(){},close(){}};
  assert.equal(await localChat(model,history,()=>{},()=>false,0,"s",project,undefined,undefined,2),"ok");
  assert.equal(calls[0].slot,2);
  assert.equal(calls[0].worker,undefined);
  assert.deepEqual(decisions,[{id:7,allow:true,slot:2}]);
});

test("the reserved suggestion slot reaches the native command without a worker or project", async () => {
  assert.equal(SUGGESTION_SLOT, LEAD_SLOTS + 1);
  const calls = [];
  window.__TAURI_INTERNALS__.invoke = async (name, args) => {
    assert.equal(name, "local_opencode");
    calls.push(args);
    args.stream.onmessage("next step");
  };
  const shown = [];
  assert.equal(await localChat(model, history, s => shown.push(s), () => false, 0, "s:suggestion", undefined, undefined, undefined, SUGGESTION_SLOT), "ok");
  assert.equal(calls[0].slot, SUGGESTION_SLOT);
  assert.equal(calls[0].worker, undefined);
  assert.equal(calls[0].root, undefined);
  assert.deepEqual(shown, ["next step"]);
  // Wiring guard: the hint must use the reserved lead slot, never worker 6
  // (worker pools reject project-less prompts with worker_scope).
  const app = readFileSync(new URL("../src/app/App.tsx", import.meta.url), "utf8");
  assert.match(app, /undefined, undefined, undefined, SUGGESTION_SLOT\)/);
  assert.doesNotMatch(app, /target, undefined, 6\)/);
});

test("native Build passes the selected folder, previews tools and handles a one-time decision", async () => {
  const decisions = [], previews = [], calls = [];
  let output = "";
  window.__TAURI_INTERNALS__.invoke = async (name,args) => {
    if (name === "answer_opencode") { decisions.push(args); return true; }
    assert.equal(name,"local_opencode");
    calls.push(args);
    const tools = [
      {kind:"read",rawInput:{path:"a.ts"}},
      {kind:"edit",rawInput:{path:"a.ts"},content:[{type:"diff",path:"a.ts",oldText:"a",newText:"b"}]},
      {kind:"execute",rawInput:{command:"npm test"}},
    ];
    for (const [i,tool] of tools.entries()) {
      args.stream.onmessage({permission:i,tool:{...tool,toolCallId:String(i)}});
      await new Promise(r=>setImmediate(r));
      assert.deepEqual(decisions[i],{id:i,allow:true});
      args.stream.onmessage({finished:String(i),status:"completed"});
    }
    args.stream.onmessage("done");
  };
  const project = {root:"D:/fixture",mode:"Build",approve:async p=>{previews.push(p);return true;},refresh(){},close(){}};
  const result = await localChat(model,history,s=>{output=s;},()=>false,0,"p",project);
  assert.equal(result,"ok");
  assert.equal(calls.length,1);
  assert.equal(calls[0].prompt,"hello");
  assert.equal(calls[0].root,project.root);
  assert.equal(calls[0].build,true);
  assert.deepEqual(previews.map(p=>p.kind),["read","write","run"]);
  assert.equal(previews[1].before,"a");
  assert.equal(previews[1].text,"b");
  assert.equal(previews[2].text,"npm test");
  assert.match(output,/done/);
});

test("Plan rejects shell execution and project scope never crosses folders", async () => {
  const calls = [];
  let answer;
  window.__TAURI_INTERNALS__.invoke = async (name,args) => {
    if (name === "answer_opencode") { answer=args; return; }
    calls.push(args);
    if (calls.length === 1) return args.stream.onmessage("ok");
    args.stream.onmessage({permission:42,tool:{kind:"execute",rawInput:{command:"npm test"}}});
    await new Promise(r=>setImmediate(r));
    throw "denied";
  };
  const project = {root:"D:/a",mode:"Plan",approve:async()=>assert.fail(),refresh(){},close(){}};
  await localChat(model,history,()=>{},()=>false,0,"s",project);
  const more=[...history,{role:"assistant",content:"ok"},{role:"user",content:"next"}];
  const result=await localChat(model,more,()=>{},()=>false,0,"s",{...project,root:"D:/b"});
  assert.equal(result,"cancelled");
  assert.equal(calls[1].parent,null);
  assert.equal(calls[1].build,false);
  assert.deepEqual(answer,{id:42,allow:false});
});

test("a prompt that never started is reported skippable, without localChat retrying it itself", async () => {
  let calls = 0;
  native(async args => { if (++calls === 2) throw "rejected"; args.stream.onmessage("ok"); });
  await localChat(model,history,()=>{},()=>false,3,"current");
  const next = [...history,{role:"assistant",content:"ok"},{role:"user",content:"continue"}];
  assert.equal(await localChat(model,next,()=>{},()=>false,3,"current"),"unavailable");
  assert.equal(calls,2);
});

test("pre-start engine and auth failures are skippable, but not after an approved tool", async () => {
  for (const error of ["timeout", "exited", "busy", "http:401", "http:403"]) {
    native(async () => { throw error; });
    assert.equal(await localChat(model, history, () => {}, () => false), "unavailable", error);
  }
  // An approved tool already ran on this attempt: the failure stays final.
  const decisions = [];
  window.__TAURI_INTERNALS__.invoke = async (name, args) => {
    if (name === "answer_opencode") { decisions.push(args); return; }
    assert.equal(name, "local_opencode");
    args.stream.onmessage({permission: 3, tool: {kind: "read", rawInput: {path: "a.ts"}, toolCallId: "t1"}});
    await new Promise(r => setImmediate(r));
    throw "timeout";
  };
  const project = {root: "D:/fixture", mode: "Build", approve: async () => true, refresh() {}, close() {}};
  assert.equal(await localChat(model, history, () => {}, () => false, 0, "", project), "engineTimeout");
  assert.deepEqual(decisions, [{id: 3, allow: true}]);
});

test("a request the model does not take keeps its status and reason for the next model", async () => {
  for (const [error, expected] of [["http:400:parameter", "refused:400:parameter"], ["http:422", "refused:422"], ["http:402:credit", "refused:402:credit"]]) {
    native(async () => { throw error; });
    let code = "";
    assert.equal(await localChat(model, history, () => {}, () => false, 0, "", undefined, undefined, undefined, undefined, value => { code = value; }), expected);
    assert.equal(code, error);
  }
  assert.equal(failureCode("http:400:Private words"), "unknown");
});

test("ACP distinguishes a timeout from a lost engine without replaying partial work", async () => {
  for (const [error, expected] of [["timeout","engineTimeout"], ["exited","engineDisconnected"],
    ["pipe","engineDisconnected"], ["http:401",401], ["http:402",402], ["http:400:parameter",400], ["http:999","localError"], ["closed","localError"]]) {
    let calls = 0;
    const shown = [];
    native(async args => {
      calls++;
      args.stream.onmessage("partial");
      throw error;
    });
    assert.equal(await localChat(model, history, value => shown.push(value), () => false), expected);
    assert.equal(calls, 1);
    assert.deepEqual(shown, ["partial"]);
  }
});

test("a limit or a silent model in the middle of work is marked, so another profile can go on", async () => {
  // Before any progress: the limit is reported so another profile can take over.
  native(async () => { throw "rate_limited"; });
  const unknown = await localChat(model, history, () => {}, () => false);
  assert.equal(unknown.name, model);
  assert.equal(unknown.estimated, true);
  assert.ok(unknown.until > Date.now());
  native(async () => { throw "rate_limited:5000"; });
  const pause = await localChat(model, history, () => {}, () => false);
  assert.equal(typeof pause === "object" && pause.free, true);
  native(async () => { throw "stalled"; });
  assert.equal(await localChat(model, history, () => {}, () => false), "unavailable");
  // After an approved tool ran the same request must not simply start again.
  const decisions = [];
  window.__TAURI_INTERNALS__.invoke = async (name, args) => {
    if (name === "answer_opencode") { decisions.push(args); return; }
    assert.equal(name, "local_opencode");
    args.stream.onmessage({permission: 7, tool: {kind: "read", rawInput: {path: "a.ts"}, toolCallId: "t1"}});
    await new Promise(r => setImmediate(r));
    throw problem;
  };
  let problem = "rate_limited:9000";
  const project = {root: "D:/fixture", mode: "Build", approve: async () => true, refresh() {}, close() {}};
  const cut = await localChat(model, history, () => {}, () => false, 0, "", project);
  assert.equal(cut.partial, true);
  assert.ok(cut.until > Date.now() + 8000 && cut.until <= Date.now() + 9000);
  assert.deepEqual(decisions, [{id: 7, allow: true}]);
  problem = "stalled";
  assert.equal(await localChat(model, history, () => {}, () => false, 0, "", project), "stalled");
});

test("a new engine session gets the pictures of earlier messages, a busy model is shown", async () => {
  const image = { mediaType: "image/png", data: "AAAA" }, steps = []; let prompt;
  native(async args => { prompt = args.prompt; args.stream.onmessage({ busy: 1 }); args.stream.onmessage("ok"); });
  await localChat(model, [{ role: "user", content: "look", images: [image] }, { role: "assistant", content: "cut" }, { role: "user", content: "go on" }],
    () => {}, () => false, 0, "", { root: "D:/fixture", mode: "Build", approve: async () => true, refresh() {}, close() {}, step: now => steps.push(now?.kind) });
  assert.deepEqual(JSON.parse(prompt.slice(prompt.indexOf("{"))).images, [image]);
  assert.deepEqual(steps, ["busy", undefined]);
});

// The same file is read by the Rust test of prompt_parts, so both sides keep one format.
test("photos reach the native side in the format it reads", async () => {
  const wire = JSON.parse(readFileSync(new URL("./fixtures/photo-prompt.json", import.meta.url), "utf8")); let prompt;
  native(async args => { prompt = args.prompt; args.stream.onmessage("ok"); });
  assert.equal(await localChat(model, [{ role: "user", content: wire.text, images: wire.images }], () => {}, () => false), "ok");
  assert.ok(prompt.startsWith("\u0001NVIMG1:"));
  assert.deepEqual(JSON.parse(prompt.slice(prompt.indexOf("{"))), wire);
});

test("a photo the app cannot read is one final failure, not a problem of the profile", async () => {
  const limits = new Map(), used = [];
  native(async args => { used.push(args.profile); throw "images"; });
  const turns = [{ role: "user", content: "look", images: [{ mediaType: "image/png", data: "AAAA" }] }];
  const outcome = await withCandidates(profileCandidates([model, "opencode/spare-free"], [1, 2, 3]), limits, () => false,
    ({ model, profile }) => localChat(model, turns, () => {}, () => false, profile));
  assert.equal(outcome, "badImage");
  assert.deepEqual(used, [1]);
  assert.equal(limits.size, 0);
});

// The engine drops the text of a refusal and reports an empty reply.
test("a reply the model left empty is final: no other profile or model gets the request", async () => {
  for (const before of [undefined, "Looking at the files."]) {
    const used = [], causes = [], limits = new Map();
    native(async args => { used.push([args.profile, args.model]); if (before) args.stream.onmessage(before); throw "empty_reply"; });
    assert.equal(await withCandidates(profileCandidates([model, "opencode/spare-free"], [1, 2, 3]), limits, () => false, ({ model, profile }) =>
      localChat(model, history, () => {}, () => false, profile, "", undefined, undefined, undefined, undefined, code => causes.push(code))), "emptyReply");
    assert.deepEqual([used, causes, limits.size], [[[1, model]], ["empty_reply"], 0]);
  }
});

test("a wrong request is not repeated on other profiles, and its exact cause is reported without private text", async () => {
  for (const error of ["prompt", "turn", "scope", "worker_scope", "worker", "slot"]) {
    const used = [], causes = [];
    native(async args => { used.push(args.profile); throw error; });
    assert.equal(await withCandidates(profileCandidates([model], [1, 2, 3]), new Map(), () => false, ({ model, profile }) =>
      localChat(model, history, () => {}, () => false, profile, "", undefined, undefined, undefined, undefined, code => causes.push(code))), "localError");
    assert.deepEqual([used, causes], [[1], [error]]);
  }
  assert.equal(failureCode("rate_limited:5000"), "rate_limited:5000");
  for (const error of [Error("private"), "C:\\Users\\someone is missing", "", undefined]) assert.equal(failureCode(error), "unknown");
});

test("connection stages stay out of chat text and never ask for permission", async () => {
  const stages = [], messages = [];
  native(async ({stream, model: selected}) => {
    stream.onmessage({stage:"enginePrepare"});
    stream.onmessage({stage:"engineInit"});
    stream.onmessage({stage:"engineSession"});
    if (!selected) return [{id:model, name:"Muse"}];
    stream.onmessage({stage:"engineReady"});
    stream.onmessage("done");
  });
  await localCatalog(1, s => stages.push(s));
  assert.deepEqual(stages, ["enginePrepare", "engineInit", "engineSession"]);
  stages.length = 0;
  await localChat(model, history, text => messages.push(text), () => false, 1, "", undefined, undefined, s => stages.push(s));
  assert.deepEqual(stages, ["enginePrepare", "engineInit", "engineSession", undefined]);
  assert.deepEqual(messages, ["done"]);
});

test("discovery waits for an earlier WebView lease on the same profile", async () => {
  const stages = [];
  let calls = 0;
  native(async args => {
    assert.equal(args.profile, 1);
    assert.equal(args.model, null);
    assert.equal(args.prompt, null);
    if (++calls === 1) throw "busy";
    return [{ id: model, name: "Muse" }];
  });
  const [row] = await localCatalog(1, stage => stages.push(stage));
  assert.equal(row.id, model);
  assert.equal(calls, 2);
  assert.deepEqual(stages, ["engineSession"]);
});

test("catalog errors and busy chat prompts are not replayed", async () => {
  let calls = 0;
  native(async args => { calls++; throw args.model ? "busy" : "catalog"; });
  await assert.rejects(localCatalog(1), error => error === "catalog");
  assert.equal(await localChat(model, history, () => {}, () => false, 1), "unavailable");
  assert.equal(calls, 2);
});

test("automatic connection honors opt-out, saved profile and direct provider", () => {
  assert.equal(startupProfile([1,2], 0, null, false), 1);
  assert.equal(startupProfile([1,2], 2, "1", true), 2);
  assert.equal(startupProfile([1], 2, "1", false), undefined);
  assert.equal(startupProfile([1], 1, "0", false), undefined);
  assert.equal(startupProfile([1], 0, null, true), undefined);
  assert.equal(startupProfile([], 0, "1", false), 0);
});

test("worker reports omit successful activity and keep failures and refreshes", async () => {
  native(()=>{});
  window.__TAURI_INTERNALS__.invoke = async (name,args) => {
    if (name === "answer_opencode") return;
    for (const id of ["completed","failed"]) {
      args.stream.onmessage({permission:1,tool:{kind:"edit",toolCallId:id,rawInput:{path:id+".ts"}}});
      await new Promise(r=>setImmediate(r));
      args.stream.onmessage({finished:id,status:id});
    }
    args.stream.onmessage("Exact result");
  };
  let count=0, output="";
  const project={root:"D:/fixture",mode:"Build",approve:async()=>true,refresh(){count++},close(){}};
  await localChat(model,history,t=>{output=t},()=>false,0,"",project,1);
  assert.equal(count,2);
  assert.doesNotMatch(output,/completed.ts/);
  assert.match(output,/failed.ts/);
  assert.ok(output.endsWith("Exact result"));
});

test("an edited file is copied before the engine may touch it and again when it is done", async () => {
  const order = [];
  native(() => {});
  window.__TAURI_INTERNALS__.invoke = async (name, args) => {
    if (name === "answer_opencode") { order.push("allow " + args.allow); return; }
    const path = "D:/fixture/a.ts";
    args.stream.onmessage({ permission: 1, tool: { kind: "read", toolCallId: "r", rawInput: { path } } });
    await new Promise(r => setTimeout(r, 5));
    args.stream.onmessage({ permission: 2, tool: { kind: "edit", toolCallId: "e", rawInput: {}, locations: [{ path }],
      content: [{ type: "diff", path, oldText: "1", newText: "2" }] } });
    await new Promise(r => setTimeout(r, 30));
    args.stream.onmessage({ finished: "e", status: "completed" });
  };
  const project = { root: "D:/fixture", mode: "Build", approve: async () => true, refresh() {}, close() {}, touch: {
    before: async paths => { await new Promise(r => setTimeout(r, 10)); order.push("before " + paths); },
    after: async paths => { order.push("after " + paths); },
  } };
  await localChat(model, history, () => {}, () => false, 0, "", project);
  assert.deepEqual(order, ["allow true", "before D:/fixture/a.ts", "allow true", "after D:/fixture/a.ts"]);
});

test("a server-provided reset time reaches the chat", async () => {
  native(async () => { throw "rate_limited:60000"; });
  const before = Date.now();
  const limit = await localChat(model, history, () => {}, () => false);
  assert.equal(limit.free, true);
  assert.ok(limit.until >= before + 60000 && limit.until <= Date.now() + 60000);
});

import { attachmentPrompt, canReadAttachment, readAttachments } from "../src/app/attachments.ts";

test("attachments preserve the user's instructions and file order", async () => {
  const files = [new File(["first"],"x.md"),new File(["second"],"y.rs")];
  const prompt = attachmentPrompt("compare these", "x.md, y.rs", await readAttachments(files));
  assert.equal(prompt, "compare these\n\nx.md, y.rs\n\n--- x.md ---\nfirst\n\n--- y.rs ---\nsecond");
});

test("binary, unreadable and large attachments do not replace or erase the prompt", async () => {
  const binary = new File(["data"],"image.png");
  const large = new File(["z".repeat(200001)],"large.md");
  const moved = new File(["missing"],"lost.txt");
  moved.arrayBuffer = async () => { throw Error("moved"); };
  assert.ok(!canReadAttachment(large) && !canReadAttachment(binary));
  assert.equal(attachmentPrompt("ask","list",await readAttachments([binary,large,moved])),"ask\n\nlist");
});

test("a long file goes whole, and the model is told when one did not fit", async () => {
  const long = await readAttachments([new File(["x".repeat(90000)],"note.md")]);
  assert.equal(attachmentPrompt("", "files", long),"files\n\n--- note.md ---\n"+"x".repeat(90000));
  assert.equal(attachmentPrompt("", "files", [...long, { name: "b.txt", text: "abcdef" }], 90002),
    "files\n\n--- note.md ---\n"+"x".repeat(90000)+"\n\n--- b.txt ---\nab\n[Only the first 2 of 6 characters of this file are here]");
});

test("a multi-line command takes one line in the reply, for the lead and for agents", async () => {
  const command = "$env:PYTHONIOENCODING='utf-8'; @'\r\nimport re\n\n\tprint(\"<b>hi</b>\")\n'@ | python -\n" + "x".repeat(400);
  const run = async (status, worker) => {
    let output = "", done;
    window.__TAURI_INTERNALS__.invoke = async (name, args) => {
      if (name === "answer_opencode") return;
      args.stream.onmessage("Checking.");
      args.stream.onmessage({permission:1,tool:{kind:"execute",toolCallId:"1",rawInput:{command}}});
      await new Promise(r=>setImmediate(r));
      args.stream.onmessage({finished:"1",status});
      args.stream.onmessage("Found it.");
    };
    const project = {root:"D:/lines",mode:"Build",approve:async()=>true,refresh(){},close(){},done:t=>{done=t;}};
    await localChat(model,history,s=>{output=s;},()=>false,0,"lines",project,worker);
    return { lines: output.split("\n"), done };
  };
  for (const [status, mark] of [["completed","✓"],["failed","✗"]]) {
    const { lines, done } = await run(status);
    assert.equal(lines.length, 3);
    assert.equal(lines[0], "Checking.");
    assert.ok(lines[1].startsWith(mark + " $env:PYTHONIOENCODING='utf-8'; @' import re print("));
    assert.ok(lines[1].length <= 202);
    assert.equal(lines[2], "Found it.");
    assert.equal(done.name, lines[1].slice(2));
  }
  assert.equal((await run("failed", 1)).lines.length, 3);
});

test("a page the agent opens asks with its address, starts servers as a command and hands over the picture", async () => {
  const asked = [], pictures = [], steps = [];
  let output = "";
  window.__TAURI_INTERNALS__.invoke = async (name, args) => {
    if (name === "answer_opencode") return;
    for (const [i, rawInput] of [{ url: "index.html" }, { url: "http://localhost:5173/", start: "npm run dev", steps: [{ click: "Buy" }] }].entries()) {
      const tool = { name: "neovan-site_open", kind: "other", rawInput, toolCallId: "s" + i };
      args.stream.onmessage({ step: tool.toolCallId, kind: tool.kind, name: tool.name, target: rawInput.url });
      args.stream.onmessage({ permission: i, tool });
      await new Promise(r => setImmediate(r));
      args.stream.onmessage({ finished: tool.toolCallId, status: i ? "failed" : "completed", picture: "/9j/" + i });
    }
  };
  await localChat(model, history, s => { output = s; }, () => false, 0, "site", { root: "D:/w", mode: "Build",
    approve: async a => { asked.push(a); return true; }, refresh() {}, close() {}, step: s => { if (s) steps.push(s.kind + " " + s.text); }, picture: p => pictures.push(p) });
  assert.deepEqual(asked.map(a => [a.kind, a.label]), [["site", "index.html"], ["run", "http://localhost:5173/"]]);
  assert.ok(asked[1].text.startsWith("npm run dev\n") && asked[1].text.includes("Buy"));
  assert.deepEqual(pictures, ["/9j/0"]);
  assert.equal(output, "✓ page: index.html\n✗ page: http://localhost:5173/\n");
  assert.deepEqual(steps, ["fetch index.html", "fetch http://localhost:5173/"]);
});

test("web and server tools ask with their real target, and the running step is shown", async () => {
  const asked = [], steps = [], answers = [];
  let output = "", mode = "Build";
  const run = async () => {
    window.__TAURI_INTERNALS__.invoke = async (name, args) => {
      if (name === "answer_opencode") { answers.push(args.allow); return; }
      const tools = [
        { name: "websearch", kind: "other", title: "tauri", rawInput: { query: "tauri" } },
        { name: "webfetch", kind: "fetch", title: "https://a.b/c", rawInput: { url: "https://a.b/c" } },
        { name: "demo_echo", kind: "other", title: "demo_echo", rawInput: { text: "hey" } },
      ];
      for (const [i, tool] of tools.entries()) {
        const id = String(i);
        args.stream.onmessage({ step: id, kind: tool.kind, name: tool.name, target: tool.rawInput.query ?? tool.rawInput.url ?? "" });
        args.stream.onmessage({ permission: i, tool: { ...tool, toolCallId: id } });
        await new Promise(r => setImmediate(r));
        args.stream.onmessage({ finished: id, status: "completed" });
      }
      args.stream.onmessage("done");
    };
    await localChat(model, history, s => { output = s; }, () => false, 0, "web" + mode, { root: "D:/w", mode,
      approve: async a => { asked.push([a.kind, a.label]); return true; }, refresh() {}, close() {}, step: s => steps.push(s && s.kind + " " + s.text) });
  };
  await run();
  assert.deepEqual(asked, [["web", "tauri"], ["web", "https://a.b/c"], ["mcp", "demo_echo"]]);
  assert.deepEqual(answers, [true, true, true]);
  assert.equal(output, "✓ web: tauri\n✓ https://a.b/c\n✓ demo_echo\ndone");
  assert.deepEqual(steps, ["web tauri", undefined, "fetch https://a.b/c", undefined, "use demo_echo", undefined]);
  asked.length = answers.length = 0; mode = "Plan";
  await run();
  assert.deepEqual(asked.map(a => a[0]), ["web", "web"], "a plan may look things up but not use servers");
  assert.deepEqual(answers, [true, true, false]);
});

test("a question of the agent waits for the user and the answer stays in the chat", async () => {
  const form = { properties: { q0: { type: "string", title: "Color", description: "Which color?", oneOf: [{ const: "Red", title: "Red" }] } } };
  const run = async question => {
    const answers = []; let shown = "", done;
    window.__TAURI_INTERNALS__.invoke = async (name, args) => {
      if (name === "answer_opencode") { answers.push(args); done(); return true; }
      if (name !== "local_opencode") return null;
      const wait = new Promise(r => { done = r; });
      args.stream.onmessage("Let me ask.");
      args.stream.onmessage({ permission: 7, tool: { toolCallId: "c", kind: "question", rawInput: {}, form } });
      await wait;
      if (!answers[0].allow) throw "denied";
      args.stream.onmessage("Painted.");
    };
    const outcome = await localChat(model, history, text => { shown = text; }, () => false, 0, "", {
      root: "C:\\demo", mode: "Plan", approve: async () => false, close() {}, refresh() {}, question }, undefined, undefined, 2);
    return { outcome, shown, answers };
  };
  assert.deepEqual(await run(async questions => ({ [questions[0].id]: "Red" })), { outcome: "ok", shown: "Let me ask.\n\n**Which color?** Red\n\nPainted.",
    answers: [{ id: 7, allow: true, answer: { q0: "Red" }, slot: 2 }] });
  const skipped = await run(async () => ({}));
  assert.deepEqual(skipped.answers[0].answer, {});
  assert.equal(skipped.shown, "Let me ask.\n\nPainted.");
  const stopped = await run(async () => undefined);
  assert.equal(stopped.outcome, "cancelled");
  assert.equal(stopped.answers[0].allow, false);
});
