import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { open, reply, serve, served, stopServers, target } from "../src-tauri/src/site.mjs";

function folder(t) {
  const top = fs.mkdtempSync(path.join(os.tmpdir(), "neovan-site-")), root = path.join(top, "project");
  t.after(() => fs.rmSync(top, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }));
  fs.mkdirSync(path.join(root, "dist", "assets"), { recursive: true });
  fs.writeFileSync(path.join(top, "outside.html"), "outside");
  for (const [name, text] of [["index.html", "<h1>Home</h1>"], [".env", "KEY=1"], ["my.key", "k"], ["dist/index.html", "built"], ["dist/assets/a.js", "1"]]) fs.writeFileSync(path.join(root, name), text);
  return root;
}
const get = (url, headers = {}) => new Promise((done, fail) => http.get(url, { headers }, r => { let body = ""; r.on("data", c => body += c).on("end", () => done([r.statusCode, body])); }).on("error", fail));

test("a page is an http address or a file of the project", () => {
  assert.deepEqual(target("localhost:5173/a"), { address: "http://localhost:5173/a" });
  assert.deepEqual(target("https://example.com"), { address: "https://example.com/" });
  assert.deepEqual(target(".\\pages\\a.html"), { file: "pages/a.html" });
  for (const bad of ["", "file:///c:/x.html", "C:\\x.html", "javascript:alert(1)", "\\\\server\\x", "data:text/html,x"]) assert.throws(() => target(bad), undefined, bad);
});

test("only ordinary files inside the project are served", async t => {
  const root = folder(t);
  assert.ok(served(root, "/index.html") && served(root, "dist"));
  for (const bad of ["../outside.html", "/.env", "my.key", "/none.html", "a/../../outside.html"]) assert.equal(served(root, bad), undefined, bad);
  const site = await serve(root, "dist/index.html");
  t.after(site.close);
  assert.deepEqual(await get(site.origin + "/dist/index.html"), [200, "built"]);
  // A built page asks for its files from the top.
  assert.deepEqual(await get(site.origin + "/assets/a.js"), [200, "1"]);
  assert.equal((await get(site.origin + "/%2e%2e/outside.html"))[0], 404);
  assert.equal((await get(site.origin + "/.env"))[0], 404);
  assert.equal((await get(site.origin + "/index.html", { host: "evil.example" }))[0], 404);
});

test("the tool speaks the protocol and explains what went wrong", async t => {
  const root = folder(t), ask = (method, params) => reply({ jsonrpc: "2.0", id: 1, method, params }, root);
  assert.equal(await reply({ method: "notifications/initialized" }, root), undefined);
  assert.ok((await ask("initialize", { protocolVersion: "x" })).result.capabilities.tools);
  assert.deepEqual((await ask("tools/list")).result.tools.map(x => x.name), ["open"]);
  assert.ok((await ask("other")).error);
  const call = async args => { const { result } = await ask("tools/call", { name: "open", arguments: args }); assert.ok(result.isError); return result.content[0].text; };
  assert.match(await call({ url: "../outside.html" }), /no such page/);
  assert.match(await call({ url: "https://example.com", start: "npm run dev" }), /localhost/);
  assert.match(await call({ url: "http://localhost:59321/", start: "echo broken start" }), /ended[\s\S]*broken start/);
  stopServers();
});

// Needs Edge or Chrome: NEOVAN_LIVE_SITE=1
test("a real browser shows the page, does the steps and reports problems", { skip: !process.env.NEOVAN_LIVE_SITE }, async t => {
  const root = folder(t);
  fs.writeFileSync(path.join(root, "app.js"), "document.querySelector('form').onsubmit = e => { e.preventDefault(); out.textContent = 'Hello, ' + who.value; }; console.error('odd thing');");
  fs.writeFileSync(path.join(root, "index.html"), "<!doctype html><meta name=viewport content='width=device-width'><title>Demo</title><form><label>Name <input id=who></label><button>Send it</button></form><p id=out></p><div style='width:900px'>wide</div><img src=none.png><script type=module src=app.js></script>");
  const { content, isError } = await open({ url: "index.html", width: 390, steps: [{ type: "Ann", into: "Name" }, { click: "Send it" }, { click: "Not here" }] }, root);
  assert.ok(!isError);
  for (const part of [/Title: Demo/, /Hello, Ann/, /console\.error: odd thing/, /HTTP 404: .*none\.png/, /scrolls sideways/, /stopped here: Nothing .*Not here/]) assert.match(content[0].text, part);
  assert.ok(content[1].mimeType === "image/jpeg" && content[1].data.length > 1000);
  if (process.env.NEOVAN_SHOT) fs.writeFileSync(process.env.NEOVAN_SHOT, Buffer.from(content[1].data, "base64"));
  fs.writeFileSync(path.join(root, "server.mjs"), "import http from 'node:http'; setTimeout(() => http.createServer((q, r) => r.end('<title>Own</title>served')).listen(59322), 1500);");
  const own = { url: "http://localhost:59322/", start: "node server.mjs" };
  for (let i = 0; i < 2; i++) assert.match((await open(own, root)).content[0].text, /Title: Own[\s\S]*served/);
  fs.writeFileSync(path.join(root, "old.html"), "<!doctype html>old");
  assert.match((await open({ url: "old.html", width: 390 }, root)).content[0].text, /no viewport tag/);
  stopServers();
  await new Promise(done => setTimeout(done, 500));
  await assert.rejects(get(own.url));
});
