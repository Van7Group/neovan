import { test } from "node:test";
import assert from "node:assert/strict";
import { build } from "esbuild";
import { nextInGrid } from "../src/components/ui/menuKeys.ts";

const { outputFiles } = await build({
  stdin: { resolveDir: ".", loader: "tsx", contents: `import { renderToStaticMarkup } from "react-dom/server.browser";
    import { LanguageProvider } from "./src/app/i18n";
    import { CommandPalette } from "./src/components/CommandPalette";
    import SessionHeader from "./src/components/layout/SessionHeader";
    import Sidebar from "./src/components/layout/Sidebar";
    import Titlebar from "./src/components/layout/Titlebar";
    import { DropMenu, PickButton } from "./src/components/ui/controls";
    const parts = { CommandPalette, SessionHeader, Sidebar, Titlebar, DropMenu, PickButton };
    export const show = (name, props) => { const Part = parts[name];
      return renderToStaticMarkup(<LanguageProvider><Part {...props} /></LanguageProvider>); };` },
  bundle: true, format: "esm", write: false, jsx: "automatic", define: { "process.env.NODE_ENV": '"production"' },
  // The renderer would keep a real channel open, and the test run with it.
  banner: { js: "class MessageChannel { port1 = {}; port2 = { postMessage() {} }; }" },
});
Object.assign(globalThis, {
  window: Object.assign(new EventTarget(), {}),
  localStorage: { getItem: () => null, setItem() {} },
});
const { show } = await import("data:text/javascript;base64," + Buffer.from(outputFiles[0].contents).toString("base64"));

const nothing = () => {};
// The opening tag that contains this text.
const tag = (html: string, part: string) => {
  const found = [...html.matchAll(/<[a-z][^>]*>/g)].map(m => m[0]).find(t => t.includes(part));
  assert.ok(found, part);
  return found;
};
const project = (id: string, sessions: object[]) => ({ id, name: id, icon: "code", dot: "#4f83cc", sessions });
const sidebar = (activeSessionId: string) => show("Sidebar", {
  projects: [project("alpha", [{ id: "a1", title: "live" }, { id: "a2", title: "old", archived: true }])], runs: [], activeSessionId,
});

test("arrows walk through a grid of icons by rows", () => {
  // Three in the first row, two in the second, then a row with another step.
  const items = [[0, 0], [34, 0], [68, 0], [0, 34], [34, 34], [0, 90], [30, 90], [60, 90]].map(([left, top]) => ({ left, top }));
  assert.equal(nextInGrid("ArrowRight", 2, items), 3);
  assert.equal(nextInGrid("ArrowLeft", 0, items), 7);
  assert.equal(nextInGrid("ArrowDown", 0, items), 3);
  assert.equal(nextInGrid("ArrowDown", 2, items), 4);
  assert.equal(nextInGrid("ArrowDown", 4, items), 6);
  assert.equal(nextInGrid("ArrowUp", 7, items), 4);
  assert.equal(nextInGrid("ArrowUp", 1, items), undefined);
  assert.equal(nextInGrid("ArrowDown", 6, items), undefined);
  assert.deepEqual([nextInGrid("Home", 4, items), nextInGrid("End", 4, items), nextInGrid("a", 4, items)], [0, 7, undefined]);
});

test("the state of the archive is the one on the screen", () => {
  const closed = sidebar("a1"), open = sidebar("a2");
  assert.match(tag(closed, "archive-row"), /aria-expanded="false"/);
  assert.ok(!closed.includes('title="old"'));
  assert.match(tag(open, "archive-row"), /aria-expanded="true"/);
  assert.ok(open.includes('title="old"'));
  assert.match(tag(closed, "proj-name-btn"), /aria-expanded="true"/);
});

test("buttons say what they open and whether a panel is shown", () => {
  for (const on of [true, false]) {
    assert.match(tag(show("Titlebar", { sideOpen: on, onMenu: nothing, onToggleSide: nothing }), 'aria-label="Sidebar"'), new RegExp(`aria-pressed="${on}"`));
    const header = show("SessionHeader", {
      project: project("alpha", []), title: "chat", working: false, panelOpen: on,
      meters: { provider: { scoped: [], usage: {}, profile: 0, limitsOf: () => new Map() }, userTokens: 0, tokens: 0, messages: 0 },
    });
    assert.match(tag(header, 'aria-label="Panel"'), new RegExp(`aria-pressed="${on}"`));
    assert.match(tag(header, 'aria-label="More"'), /aria-haspopup="menu"/);
    assert.match(tag(header, "proj-tile-btn"), /aria-haspopup="dialog"/);
    assert.equal(header.match(/class="meter-btn"[^>]*aria-haspopup="dialog"/g)?.length, 2);
    // Names are parted by an icon, not by a typed sign.
    assert.match(header, /<svg[^>]*crumb-sep/);
    assert.doesNotMatch(header, />\s*[/|]\s*</);
  }
  assert.match(tag(sidebar("a1"), "proj-tile-btn"), /aria-haspopup="dialog"/);
});

test("a drop menu is a menu for a screen reader", () => {
  const html = show("DropMenu", { id: "effort", items: [{ label: "high", active: true }, { label: "low" }], onPick: nothing });
  assert.match(tag(html, "drop-menu"), /id="effort".*role="menu"/);
  assert.equal(html.match(/role="menuitem"/g)?.length, 2);
  assert.match(show("PickButton", { label: "high", open: false, onClick: nothing }), /aria-haspopup="menu"/);
  assert.match(show("PickButton", { label: "model", popup: "dialog", open: true, onClick: nothing }), /aria-haspopup="dialog" aria-expanded="true"/);
});

test("the command field has a name of its own", () => {
  assert.match(tag(show("CommandPalette", { commands: [], onClose: nothing }), 'role="combobox"'), /aria-label="Command menu"/);
});
