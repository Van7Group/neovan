import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import ts from "typescript";

// The interface and Rust are checked by different compilers, so nothing else notices when one
// side renames a command or an argument. Every direct call is compared with the Rust source here.
const read = path => readFileSync(new URL("../" + path, import.meta.url), "utf8");
const files = (dir, ending) => readdirSync(new URL("../" + dir, import.meta.url), { recursive: true })
  .map(name => dir + "/" + String(name).replaceAll("\\", "/")).filter(name => ending.test(name));
const camel = name => name.replace(/_([a-z])/g, (_, letter) => letter.toUpperCase());

function split(text) {
  const parts = [""]; let depth = 0;
  for (const c of text) {
    if ("<([".includes(c)) depth++; else if (">)]".includes(c)) depth--;
    if (c === "," && !depth) parts.push(""); else parts[parts.length - 1] += c;
  }
  return parts.map(part => part.trim()).filter(Boolean);
}

function commands() {
  const found = new Map();
  for (const file of files("src-tauri/src", /\.rs$/)) {
    for (const [, name, args] of read(file).matchAll(/#\[tauri::command\]\s*pub\s+(?:async\s+)?fn\s+(\w+)\s*\(([\s\S]*?)\)\s*(?:->|\{)/g)) {
      found.set(name, new Map(split(args.replace(/\/\/.*$/gm, "")).map(arg => [arg.slice(0, arg.indexOf(":")).trim(), arg.slice(arg.indexOf(":") + 1).trim()])
        .filter(([, type]) => !/\b(AppHandle|State|Window|WebviewWindow)\b/.test(type)).map(([key, type]) => [camel(key), type.startsWith("Option<")])));
    }
  }
  return found;
}

function calls() {
  const found = [];
  for (const file of files("src", /\.tsx?$/)) {
    const source = ts.createSourceFile(file, read(file), ts.ScriptTarget.Latest, true, file.endsWith("x") ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
    const visit = node => {
      if (ts.isCallExpression(node) && node.expression.getText() === "invoke" && node.arguments[0] && ts.isStringLiteral(node.arguments[0])) {
        const always = new Set(), sometimes = new Set(), args = node.arguments[1];
        const collect = (value, keys) => {
          if (ts.isObjectLiteralExpression(value)) for (const item of value.properties) {
            if (ts.isSpreadAssignment(item)) collect(item.expression, sometimes); else keys.add(item.name.getText());
          } else ts.forEachChild(value, child => { if (!ts.isCallExpression(child)) collect(child, sometimes); });
        };
        if (args) collect(args, always);
        found.push({ where: file + ":" + (source.getLineAndCharacterOfPosition(node.getStart()).line + 1), name: node.arguments[0].text, always, sometimes });
      }
      ts.forEachChild(node, visit);
    };
    visit(source);
  }
  return found;
}

test("every call of the interface names a Rust command and its arguments exactly", () => {
  const known = commands(), registered = read("src-tauri/src/lib.rs"), all = calls();
  assert.ok(known.size > 30 && all.length > 40, "the sources could not be read");
  for (const { where, name, always, sometimes } of all) {
    const args = known.get(name);
    assert.ok(args, `${where}: no Rust command ${name}`);
    assert.match(registered, new RegExp("::" + name + "\\b"), `${where}: ${name} is not registered`);
    for (const key of [...always, ...sometimes]) assert.ok(args.has(key), `${where}: ${name} has no argument ${key}`);
    for (const [key, optional] of args) assert.ok(optional || always.has(key), `${where}: ${name} needs ${key}`);
  }
});
