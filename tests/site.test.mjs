import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { budget, open, reply, serve, served, start, stopServers, target } from "../src-tauri/src/site.mjs";

function folder(t) {
  const top = fs.mkdtempSync(path.join(os.tmpdir(), "neovan-site-")), root = path.join(top, "project");
  t.after(() => fs.rmSync(top, { recursive: true, force: true, maxRetries: 20, retryDelay: 200 }));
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

test("a command that now serves another address is started again", async t => {
  const root = folder(t), port = 59331;
  fs.writeFileSync(path.join(root, "port.txt"), String(port));
  fs.writeFileSync(path.join(root, "server.mjs"), "import fs from 'node:fs'; import http from 'node:http'; http.createServer((q, r) => r.end('up')).listen(+fs.readFileSync('port.txt', 'utf8'), '127.0.0.1');");
  const at = port => "http://127.0.0.1:" + port + "/";
  await start("node server.mjs", at(port), root);
  assert.deepEqual(await get(at(port)), [200, "up"]);
  fs.writeFileSync(path.join(root, "port.txt"), String(port + 1));
  await start("node server.mjs", at(port + 1), root);
  assert.deepEqual(await get(at(port + 1)), [200, "up"]);
  await assert.rejects(get(at(port)));
  stopServers();
});

test("a page may take as long as its own steps are allowed to", () => {
  assert.ok(budget({}) >= 9_000 + 10_000);
  assert.ok(budget({ start: "npm run dev" }) >= budget({}) + 15_000);
  assert.ok(budget({ steps: Array(5).fill({ click: "a" }) }) >= budget({}) + 5 * 3_000);
  assert.ok(budget({ steps: [{ wait: 5000 }, { wait: 1e9 }, { wait: -1 }] }) >= budget({}) + 10_000);
  assert.equal(budget({ steps: Array(500).fill({ wait: 1e9 }) }), budget({ steps: Array(20).fill({ wait: 5000 }) }));
  assert.equal(budget({ steps: "x" }), budget({}));
});

// The helper as the engine runs it.
function helper(t, root) {
  const child = spawn(process.execPath, [fileURLToPath(new URL("../src-tauri/src/site.mjs", import.meta.url)), root], { stdio: ["pipe", "pipe", "inherit"], env: { ...process.env, TEMP: path.dirname(root), TMP: path.dirname(root), TMPDIR: path.dirname(root) } });
  t.after(() => child.kill());
  let id = 0;
  return { ask: args => child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: ++id, method: "tools/call", params: { name: "open", arguments: args } }) + "\n"),
    end: () => new Promise(done => { const from = Date.now(); child.once("exit", () => done(Date.now() - from)); child.stdin.end(); }) };
}
const until = async (what, most = 15_000) => { for (const end = Date.now() + most; Date.now() < end; await new Promise(done => setTimeout(done, 100))) { try { if (await what()) return; } catch { /* not yet */ } } throw Error("Nothing happened"); };

test("nothing the helper started is left when the engine ends, also not what still waits", async t => {
  const root = folder(t);
  fs.writeFileSync(path.join(root, "server.mjs"), "import http from 'node:http'; http.createServer((q, r) => r.end('up')).listen(59341, '127.0.0.1');");
  const { ask, end } = helper(t, root);
  ask({ url: "http://127.0.0.1:59342/", start: "node server.mjs" });
  ask({ url: "http://127.0.0.1:59343/", start: "node -e \"require('fs').writeFileSync('second.txt', '')\"" });
  await until(() => get("http://127.0.0.1:59341/"));
  assert.ok(await end() < 9_000);
  // A killed process may take a moment to go on a busy computer.
  await until(() => get("http://127.0.0.1:59341/").then(() => false, () => true));
  assert.ok(!fs.existsSync(path.join(root, "second.txt")));
});

test("a browser is closed with its profile when the engine ends", { skip: !process.env.NEOVAN_LIVE_SITE }, async t => {
  const root = folder(t), top = path.dirname(root), profiles = () => fs.readdirSync(top).filter(name => name.startsWith("page-"));
  // The page never finishes loading.
  const site = http.createServer((q, r) => q.url === "/" ? r.end("<img src=/slow>") : undefined).listen(0, "127.0.0.1");
  t.after(() => { site.close(); site.closeAllConnections(); });
  await new Promise(done => site.once("listening", done));
  const url = "http://127.0.0.1:" + site.address().port + "/";
  const { ask, end } = helper(t, root);
  ask({ url, steps: Array(20).fill({ wait: 5000 }) });
  await until(() => profiles().some(name => fs.existsSync(path.join(top, name, "DevToolsActivePort"))));
  await new Promise(done => setTimeout(done, 1500));
  assert.ok(await end() < 9_000);
  assert.deepEqual(profiles(), []);
});

test("many ordinary steps fit into the time of a page", { skip: !process.env.NEOVAN_LIVE_SITE }, async t => {
  const root = folder(t);
  // Every click asks for something slow, so each step takes its whole time.
  const site = http.createServer((q, r) => q.url === "/" ? r.end("<title>Slow</title><button onclick=\"fetch('/slow?' + Math.random())\">Go</button>") : undefined).listen(0, "127.0.0.1");
  t.after(() => { site.close(); site.closeAllConnections(); });
  await new Promise(done => site.once("listening", done));
  const { content, isError } = await open({ url: "http://127.0.0.1:" + site.address().port + "/", steps: Array(8).fill({ click: "Go" }) }, root);
  assert.ok(!isError, content[0].text);
  assert.equal(content[0].text.match(/clicked Go/g).length, 8);
});
