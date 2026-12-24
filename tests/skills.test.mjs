import assert from "node:assert/strict";
import { test } from "node:test";
import { expand } from "../src/app/commands.ts";
import { loadSkills, merged, personalCommands, readSkill, skillCommand } from "../src/app/skills.ts";

test("a skill is read from its file", () => {
  const skill = readSkill("Release", '\uFEFF---\r\nname: "Git Release"\r\ndescription: Prepare notes\r\n---\r\n\r\n1. Look at tags.\r\n');
  assert.deepEqual(skill, { name: "release", description: "Prepare notes", body: "1. Look at tags.", hidden: false });
  assert.equal(readSkill("long", "---\ndescription: >-\n  First line\n  and second.\nlicense: MIT\n---\nBody").description, "First line and second.");
  assert.equal(readSkill("plain", "# Do it\nnow").description, "Do it");
  assert.equal(readSkill("quiet", "---\nuser-invocable: false\n---\nBody").hidden, true);
  assert.equal(readSkill("bad name", "Body"), undefined);
  assert.equal(readSkill("empty", "---\ndescription: x\n---\n"), undefined);
});

test("a called skill sends its text, its folder and the request", () => {
  const command = skillCommand(readSkill("release", "Look at tags."), ".claude/skills/release");
  const sent = expand("/release for July", [command]).text;
  assert.match(sent, /"release"[\s\S]*\.claude\/skills\/release[\s\S]*Look at tags\.\n\nfor July$/);
  assert.match(expand("/fix 12", [skillCommand(readSkill("fix", "Fix issue $ARGUMENTS."), "x")]).text, /Fix issue 12\.$/);
  // Code samples in a skill stay as they are.
  assert.match(expand("/sum", [skillCommand(readSkill("sum", "Run awk '{print $1}'"), "x")]).text, /\{print \$1\}/);
});

test("project skills are found in every usual folder, the first one wins", async () => {
  const files = { ".claude/skills/one/SKILL.md": "First", ".agents/skills/one/SKILL.md": "Second", ".opencode/skills/two/SKILL.md": "Two",
    ".claude/skills/plan/SKILL.md": "must not replace a built-in command", ".agents/skills/quiet/SKILL.md": "---\nuser-invocable: no\n---\nx" };
  const read = async ({ tool, path }) => {
    if (tool === "read") return files[path] ?? null;
    const names = [...new Set(Object.keys(files).filter(f => f.startsWith(path + "/")).map(f => f.slice(path.length + 1).split("/")[0] + "/"))];
    if (!names.length) throw new Error("missing");
    return [...names, "README.md", "ghost/"].join("\n");
  };
  const found = await loadSkills(read);
  assert.deepEqual(found.map(c => c.name), ["one", "two"]);
  assert.match(found[0].body, /First$/);
});

test("project commands win over the user's own skills, a switched off one is gone", () => {
  const own = (name, enabled = true) => ({ name, source: "claude", enabled, dir: "C:/s/" + name, text: "own" });
  const all = merged([{ name: "deploy", description: "", body: "project" }], personalCommands([own("deploy"), own("Zip"), own("off", false)]));
  assert.deepEqual(all.map(c => [c.name, c.body === "project"]), [["deploy", true], ["zip", false]]);
});
