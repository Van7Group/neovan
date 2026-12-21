import {test} from "node:test";
import assert from "node:assert/strict";
import {baseline, downloadRatings, ratingKey, readRatings, scoreFor, teamModels} from "../src/app/ratings.ts";

const deep = revision => ({
  id:"opencode/deepseek-v4.1-flash-free", ready:1,
  name:"OpenCode API / DeepSeek V4.1 Flash " + revision + " Free",
});
const muse = {id:"opencode/muse-ember-1.1-free", name:"Muse Ember 1.1 Free", ready:1};
const aa = (name,slug,score) => ({ name,slug, evaluations:{artificial_analysis_intelligence_index:score} });
const page = (n, data) => ({
  intelligence_index_version:5.1,
  pagination:{page:n, total_pages:2, has_more:n===1}, data,
});
const a = page(1,[
  aa("DeepSeek V4.1 Flash 1017 (Max)", "deepseek-v4-1-flash-1017", 30),
  aa("DeepSeek V4.1 Flash 1214 (High)", "deepseek-v4-1-flash-high", 36),
  aa("Muse Ember 1.1 (Max)", "muse-ember-1-1", 39.5),
]);
const b = page(2,[
  aa("DeepSeek V4.1 Flash 1214 (Max)", "deepseek-v4-1-flash", 38.1),
  aa("DeepSeek V4.1 Flash (Max)", "deepseek-v4-1-flash", 90),
  aa("DeepSeek V4.1 Flash 1017 (Max)", "deepseek-v4-1-flash-1214", 85),
  aa("DeepSeek V4.1 Flash 1231", "deepseek-v4-1-flash", 41),
  aa("Other", "other", null),
]);

test("dated DeepSeek names override the shared ACP alias without borrowing scores",()=>{
  const early=deep("1017"), late=deep("1214");
  assert.equal(teamModels([early,muse],early).lead,muse);
  assert.equal(teamModels([late,muse],muse).lead,late);
  assert.equal(scoreFor(early,baseline),31);
  assert.equal(scoreFor(late,baseline),38);
  assert.equal(scoreFor(deep("1231"),baseline),undefined);
  assert.equal(ratingKey({id:late.id}),undefined);
  assert.equal(ratingKey({...late,name:"DeepSeek V4.1 Flash Free"}),undefined);
  const id="opencode/deepseek-v4.1-flash-1017-free";
  assert.equal(scoreFor({id},baseline),31);
  assert.equal(ratingKey({...late,id}),undefined);
  assert.equal(teamModels([deep("unknown"),muse],late).lead,muse);
});

test("refresh merges all pages, compares best scores for each exact version and caches decimals",async()=>{
  const calls=[];
  const snap=await downloadRatings(async n=>{calls.push(n); return n===1?a:b});
  assert.deepEqual(calls,[1,2]);
  const cached=readRatings(JSON.stringify(snap));
  assert.equal(cached.version,5.1);
  assert.equal(scoreFor(deep("1017"),cached.scores),30);
  assert.equal(scoreFor(deep("1214"),cached.scores),38.1);
  assert.equal(scoreFor(deep("1231"),cached.scores),41);
  assert.equal(cached.scores.other,undefined);
  assert.equal(teamModels([deep("1214"),muse],muse,cached.scores).lead,muse);
  assert.equal(teamModels([deep("1231"),muse],muse,cached.scores).lead.name,deep("1231").name);
});

test("invalid caches, failed requests, mixed versions and partial snapshots are never published",async()=>{
  for(const raw of [null,"{", "null", JSON.stringify({version:5,updated:1,scores:{x:"30"}})]) assert.equal(readRatings(raw),undefined);
  for(const bad of [a, {}, {...b,intelligence_index_version:6}, page(2,[]),page(2,[aa("Muse","muse",101)])]){
    await assert.rejects(downloadRatings(async n=>n===1?a:bad));
  }
  await assert.rejects(downloadRatings(async n=>{if(n===1)return a; throw Error("limited:3600")}),/limited/);
});
