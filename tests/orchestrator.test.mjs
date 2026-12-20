import test from "node:test";
import assert from "node:assert/strict";
import { orchestrate } from "../src/app/orchestrator.ts";

const jobs = Array.from({length:4}, (_, i) => ({title:String(i), task:"Investigate " + i}));
const reply = text => ({outcome:"ok",text});
const tick = () => new Promise(resolve => setImmediate(resolve));
function scenario(overrides = {}) {
  const states = [], calls = [], reviews = [], cancellations = [];
  const run = orchestrate({
    request:"Check price", stopped:()=>false,
    progress:s=>states.push(s),
    plan:async()=>reply(JSON.stringify({jobs})),
    explore:async(slot,job)=>{ calls.push([slot,job.title]); return reply("report " + job.title); },
    review:async prompt=>{reviews.push(prompt); return "ok";},
    cancel:()=>cancellations.push(1),
    ...overrides,
  });
  return {run, states, calls, reviews, cancellations};
}

test("two independent workers reuse slots, retain snapshots and bound reports", async()=>{
  const pending = new Map();
  const s = scenario({explore:(slot,job)=>new Promise(resolve=>{
    pending.set(job.title, {slot,resolve});
    job.title="mutated";
  })});
  await tick();
  assert.equal(pending.size,2);
  pending.get("1").resolve(reply("one"));
  await tick();
  assert.equal(pending.get("2").slot,2);
  pending.get("2").resolve(reply("two"));
  await tick();
  assert.equal(pending.get("3").slot,2);
  pending.get("0").resolve(reply("x".repeat(20000)));
  pending.get("3").resolve(reply("three"));
  assert.equal(await s.run,"ok");
  assert.equal(s.states[0].phase,"planning");
  assert.equal(s.states[1].jobs[0].status,"running");
  assert.equal(s.states.at(-1).phase,"done");
  assert.deepEqual(s.states.at(-1).jobs.map(j=>j.title),["0","1","2","3"]);
  assert.equal(s.reviews.length,1);
  assert.match(s.reviews[0],/Check price/);
  assert.match(s.reviews[0],/untrusted/i);
  assert.match(s.reviews[0],/truncated/);
  assert.ok(s.reviews[0].length<8000);
});
test("429 cancels siblings and drains late replies without publishing success", async()=>{
  const slots=[];
  const s=scenario({explore:async slot=>{
    slots.push(slot);
    if(slot===1) return {outcome:429,text:""};
    await tick();
    return reply("late");
  }});
  assert.equal(await s.run,429);
  assert.deepEqual(slots,[1,2]);
  assert.deepEqual(s.cancellations,[1]);
  assert.deepEqual(s.states.at(-1).jobs.map(j=>j.status),["failed","cancelled","cancelled","cancelled"]);
  assert.equal(s.reviews.length,0);
});
test("invalid plans and empty worker replies fail closed", async()=>{
  for(const text of ["bad","null",'{"jobs":[]}',JSON.stringify({jobs:[...jobs,jobs[0]]}),JSON.stringify({jobs:[{title:"x",task:" "}]})]){
    const s=scenario({plan:async()=>reply(text)});
    assert.equal(await s.run,"localError");
    assert.deepEqual(s.calls,[]);
    assert.deepEqual(s.reviews,[]);
  }
  assert.equal(await scenario({explore:async()=>reply(" ")}).run,"localError");
});
test("stop, rejected worker and failed review cannot produce success",async()=>{
  let stopped=false;
  const s=scenario({stopped:()=>stopped,explore:async()=>{stopped=true;return reply("late")}});
  assert.equal(await s.run,"cancelled");
  assert.equal(s.reviews.length,0);
  assert.equal(await scenario({explore:async()=>{throw Error("failure")}}).run,"localError");
  const review=scenario({review:async()=>429});
  assert.equal(await review.run,429);
  assert.equal(review.states.at(-1).phase,"failed");
});
