import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { teamModels } from "../src/app/ratings.ts";
import { orchestrate, conflicts } from "../src/app/orchestrator.ts";
import { decideMode } from "../src/app/automode.ts";

const jobs = Array.from({length:4}, (_, i) => ({title:String(i), task:"Investigate " + i}));
const reply = text => ({outcome:"ok",text});
const tick = () => new Promise(resolve => setImmediate(resolve));
function scenario(overrides = {}) {
  const states = [], calls = [], reviews = [], cancellations = [];
  const run = orchestrate({
    request:"Check price", stopped:()=>false,
    progress:s=>states.push(s),
    plan:async()=>reply(JSON.stringify({jobs})),
    work:async(slot,job)=>{ calls.push([slot,job.title]); return reply("report " + job.title); },
    review:async prompt=>{reviews.push(prompt); return "ok";},
    cancel:()=>cancellations.push(1),
    ...overrides,
  });
  return {run, states, calls, reviews, cancellations};
}

test("jobs run in parallel up to the limit, reuse slots and bound reports", async()=>{
  const list = Array.from({length:8}, (_, i) => ({title:String(i), task:"Investigate " + i}));
  const pending = new Map();
  const s = scenario({plan:async()=>reply(JSON.stringify({jobs:list})), work:(slot,job)=>new Promise(resolve=>{
    pending.set(job.title, {slot,resolve});
    job.title="mutated";
  })});
  await tick();
  assert.deepEqual([...pending.values()].map(p=>p.slot),[1,2,3,4,5,6]);
  pending.get("1").resolve(reply("one"));
  await tick();
  assert.equal(pending.get("6").slot,2);
  pending.get("4").resolve(reply("four"));
  await tick();
  assert.equal(pending.get("7").slot,5);
  for(const [title,p] of pending) p.resolve(reply(title==="0"?"x".repeat(20000):"r"));
  assert.equal(await s.run,"ok");
  assert.equal(s.states[0].phase,"planning");
  assert.equal(s.states.at(-1).phase,"done");
  assert.deepEqual(s.states.at(-1).jobs.map(j=>j.title),list.map(j=>j.title));
  assert.equal(s.reviews.length,1);
  assert.match(s.reviews[0],/Check price/);
  assert.match(s.reviews[0],/untrusted/i);
  assert.match(s.reviews[0],/truncated/);
  assert.ok(s.reviews[0].length<9000);
});
test("a broken agent does not waste the others and the lead is told", async()=>{
  const s=scenario({work:async(slot,job)=>job.title==="1"?{outcome:"localError",text:""}:job.title==="2"?reply(" "):reply("fine")});
  assert.equal(await s.run,"ok");
  assert.deepEqual(s.states.at(-1).jobs.map(j=>j.status),["done","failed","failed","done"]);
  assert.match(s.reviews[0],/This agent failed/);
  assert.equal(s.cancellations.length,0);
});
test("live agent output is shown but never sent to the lead", async()=>{
  const s=scenario({work:async(slot,job,update)=>{update({log:"PRIVATE LOG",changes:[{path:"a",added:1,removed:0,lines:["+x"]}]});return reply("short");}});
  assert.equal(await s.run,"ok");
  assert.equal(s.states.at(-1).jobs[0].log,"PRIVATE LOG");
  assert.equal(s.states.at(-1).jobs[0].changes.length,1);
  assert.doesNotMatch(s.reviews[0],/PRIVATE LOG/);
});
test("a limit stops new work but never discards agents already running", async()=>{
  const s=scenario({plan:async()=>reply(JSON.stringify({jobs:Array.from({length:8},(_,i)=>({title:String(i),task:"t"}))})),work:async(slot,job)=>{
    if(job.title==="1") return {outcome:{name:"m",until:5,free:true},text:""};
    await tick();
    return reply("report "+job.title);
  }});
  assert.deepEqual(await s.run,{name:"m",until:5,free:true});
  assert.deepEqual(s.states.at(-1).jobs.map(j=>j.status),["done","cancelled","done","done","done","done","cancelled","cancelled"]);
  assert.equal(s.states.at(-1).jobs[0].report,"report 0");
  assert.equal(s.states.at(-1).phase,"failed");
  assert.deepEqual(s.cancellations,[]);
  assert.equal(s.reviews.length,0);
});
test("resuming keeps finished reports and repeats only the rest without a new plan", async()=>{
  const base={task:"t",kind:"explore",files:[]};
  const resume=[{...base,title:"a",status:"done",report:"KEPT"},{...base,title:"b",status:"cancelled",log:"old"},{...base,title:"c",status:"failed",report:"broken"}];
  const s=scenario({resume,plan:async()=>{throw Error("must not plan")}});
  assert.equal(await s.run,"ok");
  assert.deepEqual(s.calls.map(c=>c[1]),["b","c"]);
  assert.match(s.reviews[0],/KEPT/);
  assert.doesNotMatch(s.reviews[0],/broken/);
  assert.deepEqual(s.states.at(-1).jobs.map(j=>j.status),["done","done","done"]);
  assert.equal(resume[1].status,"cancelled");
});
test("without a readable plan nobody but the lead works, after one more try", async()=>{
  for(const text of ["bad","null",'{"jobs":[]}',JSON.stringify({jobs:[{title:"x",task:" "}]})]){
    let asked=0;
    const s=scenario({plan:async()=>{asked++;return reply(text)}});
    assert.equal(await s.run,"ok");
    assert.equal(asked,2);
    assert.deepEqual(s.calls,[]);
    assert.equal(s.reviews.length,1);
  }
  assert.equal(await scenario({work:async()=>reply(" ")}).run,"localError");
});
test("stop, rejected worker and failed review cannot produce success",async()=>{
  let stopped=false;
  const s=scenario({stopped:()=>stopped,work:async()=>{stopped=true;return reply("late")}});
  assert.equal(await s.run,"cancelled");
  assert.equal(s.reviews.length,0);
  assert.equal(await scenario({work:async()=>{throw Error("failure")}}).run,"localError");
  const review=scenario({review:async()=>429});
  assert.equal(await review.run,429);
  assert.equal(review.states.at(-1).phase,"failed");
});

const edit=(title,files)=>({title,kind:"edit",files,task:"Change "+title});
const planned=list=>({plan:async()=>reply(JSON.stringify({jobs:list}))});
test("edit jobs with overlapping files never run together, disjoint ones do",async()=>{
  const running=new Set(), seen=[]; let peak=0;
  const s=scenario({...planned([edit("a",["src/App.tsx"]),edit("b",["SRC/"]),edit("c",["docs/guide.md"]),{title:"d",task:"read"}]),
    work:async(slot,job)=>{
      running.add(job.title); seen.push([...running].sort().join(""));
      peak=Math.max(peak,running.size);
      await tick(); await tick();
      assert.ok(!(running.has("a")&&running.has("b")),"overlapping edits ran together");
      running.delete(job.title);
      return reply("done "+job.title+" "+job.files);
    }});
  assert.equal(await s.run,"ok");
  assert.equal(peak,3);
  assert.deepEqual(s.states.at(-1).jobs.map(j=>j.status),["done","done","done","done"]);
  assert.deepEqual(s.states.at(-1).jobs.map(j=>j.kind),["edit","edit","edit","explore"]);
  assert.match(s.reviews[0],/"kind":"edit"/);
  assert.equal(s.cancellations.length,0);
});
test("a waiting worker is released when its blocker fails",async()=>{
  const s=scenario({...planned([edit("a",["x"]),edit("b",["x/y.txt"])]),
    work:async(slot,job)=>{ await tick(); return job.title==="a"?{outcome:"localError",text:""}:reply("late"); }});
  assert.equal(await s.run,"ok");
  assert.deepEqual(s.states.at(-1).jobs.map(j=>j.status),["failed","done"]);
});
test("edit scopes are normalised and unsafe paths never reach an agent",async()=>{
  const ok=scenario({...planned([edit("a",["./src\\a.ts","src/a.ts/","docs/"])])});
  assert.equal(await ok.run,"ok");
  assert.deepEqual(ok.states.at(-1).jobs[0].files,["src/a.ts","docs"]);
  const bad=["../x","/etc/x","C:/x","src/*.ts","a/../b","","a//b",".git/x"].slice(0,7);
  for(const file of bad){
    const s=scenario({...planned([edit("a",[file])])});
    assert.equal(await s.run,"ok",file);
    assert.deepEqual(s.calls,[]);
  }
  for(const list of [[],Array.from({length:11},(_,i)=>"f"+i),"x",undefined]){
    const s=scenario({...planned([{title:"a",kind:"edit",files:list,task:"t"}])});
    assert.equal(await s.run,"ok");
    assert.deepEqual(s.calls,[]);
  }
  const shell=scenario({...planned([{title:"a",kind:"shell",task:"t"}])});
  assert.equal(await shell.run,"ok");
  assert.deepEqual(shell.calls,[]);
  assert.ok(conflicts({kind:"edit",files:["a/b"]},{kind:"edit",files:["A"]}));
  assert.ok(!conflicts({kind:"edit",files:["a/b"]},{kind:"edit",files:["a/bc"]}));
  assert.ok(!conflicts({kind:"explore",files:[]},{kind:"edit",files:["a"]}));
});

test("rank ready models, keep manual fallback, leave catalog order intact", () => {
  const [unknown, muse, deep] = ["other","muse-ember-1.1","deepseek-v4.1-flash"].map(name => ({id:"opencode/"+name+"-free",ready:1,free:true}));
  deep.name = "OpenCode API / DeepSeek V4.1 Flash 1214 Free";
  const catalog = [unknown, muse, deep];
  assert.deepEqual(teamModels(catalog, unknown), {lead:deep,worker:muse});
  assert.deepEqual(catalog,[unknown,muse,deep]);
  deep.ready = 0;
  assert.deepEqual(teamModels(catalog, unknown), {lead:muse,worker:muse});
  assert.deepEqual(teamModels([unknown],unknown), {lead:unknown,worker:unknown});
  const [a,b] = [{...deep,value:"d",ready:1},{...muse,value:"m",ready:1}];
  assert.deepEqual(teamModels([a,b],a), {lead:a,worker:b});
  assert.deepEqual(teamModels([a,b],a,undefined,{lead:"m"}), {lead:b,worker:b});
  assert.deepEqual(teamModels([a,b],a,undefined,{lead:"m",worker:"d"}), {lead:b,worker:a});
  assert.deepEqual(teamModels([a,{...b,ready:0}],a,undefined,{lead:"m",worker:"gone"}), {lead:a,worker:a});
});

test("broad, multi-file and long edit jobs go to workers, not the lead", async () => {
  const s = scenario({...planned([edit("wide",["a.ts","b.ts"]),edit("one",["a.ts"]),{title:"big",task:"x".repeat(501)}])});
  assert.equal(await s.run,"ok");
  assert.deepEqual(s.calls.map(c=>c[1]).sort(),["big","one","wide"]);
  assert.deepEqual(s.states.at(-1).jobs.map(j=>j.status),["done","done","done"]);
});

import plugin, { compact } from "../src-tauri/src/context.mjs";
import { workerPrompt } from "../src/app/orchestrator.ts";

test("context hook keeps latest full lookup without rewriting session history", async () => {
  let hook;
  await plugin.setup({session:{hook(name, callback){assert.equal(name,"context");hook=callback;}}});
  const value = "a".repeat(4000);
  const lookup = (id,name="read",path="a",text=value,type="text") => ([
    {role:"assistant",content:[{type:"tool-call",name,id,input:{path}}]},
    {role:"tool",content:[{type:"tool-result",id,result:{type,value:text}}]},
  ]);
  const user = {role:"user",content:[{type:"text",text:value}]};
  for (const tool of ["read","grep","glob"]) {
    const original = [user,...lookup("1",tool),...lookup("2",tool)];
    const event = {messages:original};
    await hook(event);
    assert.equal(event.messages[0],user);
    assert.equal(event.messages[4],original[4]);
    assert.equal(original[2].content[0].result.value,value);
    assert.match(event.messages[2].content[0].result.value,/duplicate/);
    assert.deepEqual(compact(event.messages),event.messages);
  }
  for (const pair of [
    [...lookup("1"),...lookup("2","read","b")],
    [...lookup("1"),...lookup("2","read","a",value+"!"),...lookup("3")],
    [...lookup("1"),...lookup("2","read","a",value,"error")],
    ...["bash","edit"].map(name=>[...lookup("1",name),...lookup("2",name)]),
  ]) assert.deepEqual(compact(pair),pair);
});

test("brief reports preserve the worker task, scope and evidence for review",async()=>{
  const job={kind:"edit",files:["src/a.ts"],task:"Keep exact ID t_01"};
  const prompt=workerPrompt(job);
  assert.ok(prompt.endsWith(job.task));
  assert.match(prompt,/ONLY within .*src\/a.ts/);
  assert.match(prompt,/1-3 lines/);
  assert.match(workerPrompt({...job,kind:"explore"}),/No edits/);
  const s=scenario();
  await s.run;
  assert.match(s.reviews[0],/report 0/);
  assert.doesNotMatch(s.reviews[0],/"task":|"status":/);
});

test("decideMode routes ambiguous requests to plan, team or plain chat", () => {
  // Empty or whitespace stays a plain chat.
  assert.equal(decideMode(""), "chat");
  assert.equal(decideMode("   "), "chat");
  // Plan-only: asking for a plan with no implement verb, including a how-question.
  assert.equal(decideMode("составь план рефакторинга проекта"), "plan");
  assert.equal(decideMode("plan how to approach this feature"), "plan");
  assert.equal(decideMode("how should we structure the module?"), "plan");
  // A plan request that also asks to implement is not plan-only.
  assert.equal(decideMode("составь план и реализуй его сразу"), "chat");
  // Explicit multi-agent wording goes to the team.
  assert.equal(decideMode("use the orchestrator for this"), "team");
  assert.equal(decideMode("раздели на задачи и сделай"), "team");
  // Russian word endings and the common misspelling count too.
  for (const text of ["ну делай оркестратором", "ну делай окрестратором", "запусти параллельных агентов", "разделите на задачи"]) {
    assert.equal(decideMode(text), "team", text);
  }
  assert.equal(decideMode("план работ на неделю"), "plan");
  assert.equal(decideMode("планета земля"), "chat");
  assert.equal(decideMode("составь план и внедри его"), "chat");
  assert.equal(decideMode("задача 1: вход\nзадача 2: выход\nзадача 3: тесты"), "team");
  // Three or more task lines, or three or more file paths, mean a team job.
  assert.equal(decideMode("1. check the login\n2. fix the menu\n3. add a test"), "team");
  assert.equal(decideMode("- перевір вхід\n- онови меню\n- додай тест"), "team");
  // A list without work in it is not a job for a team.
  assert.equal(decideMode("1. first item\n2. second item\n3. third item"), "chat");
  assert.equal(decideMode("- молоко\n- хлеб\n- яйца"), "chat");
  assert.equal(decideMode("склади план рефакторингу"), "plan");
  assert.equal(decideMode("fă un plan pentru proiect"), "plan");
  assert.equal(decideMode("update src/a.ts and src/b.ts and src/c.ts"), "team");
  // Two paths, or a single small edit, stay a plain chat.
  assert.equal(decideMode("update src/a.ts and src/b.ts"), "chat");
  assert.equal(decideMode("fix the login bug"), "chat");
  assert.equal(decideMode("add a button to the settings page"), "chat");
  // A long, project-wide complex brief is a team job; the same words when short are not.
  assert.equal(decideMode("refactor the architecture"), "chat");
  assert.equal(decideMode("We need to refactor the architecture of the whole project and migrate the data layer across all files, redesign the module boundaries and overhaul the build."), "team");
});

test("the final answer draws a diagram only when the user asked for one", () => {
  const source = readFileSync("src/app/orchestrator.ts", "utf8");
  assert.doesNotMatch(source, /When structure, flow or dependencies matter/);
  assert.match(source, /Do not add diagrams unless the original request asks for one/);
});
