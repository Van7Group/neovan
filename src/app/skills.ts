import { COMMANDS, type CustomCommand } from "./commands.ts";

// Skills are folders with a SKILL.md, in the format Claude Code, Codex and OpenCode share.
export interface Skill { name: string; description: string; body: string; hidden: boolean }
// A skill kept on this computer for all projects.
export interface PersonalSkill { name: string; source: "neovan" | "claude" | "agents" | "opencode"; enabled: boolean; dir: string; text: string }
export const SKILL_FOLDERS = [".claude/skills", ".agents/skills", ".opencode/skills"];

// One field of the header. A long text may go on in indented lines.
function field(head: string, name: string): string {
  const found = new RegExp(`^${name}:[ \\t]*(.*(?:\\n[ \\t]+.*)*)`, "m").exec(head)?.[1] ?? "";
  return found.replace(/^[>|][+-]?(?=\s|$)/, "").replace(/\s+/g, " ").trim().replace(/^(["'])(.*)\1$/, "$2");
}

export function readSkill(folder: string, raw: string): Skill | undefined {
  if (!/^[\p{L}\p{N}_-]{1,64}$/u.test(folder)) return undefined;
  const text = raw.replace(/^\uFEFF/, "").replace(/\r\n/g, "\n");
  const head = /^---\n([\s\S]*?)\n---(?:\n|$)/.exec(text);
  const body = (head ? text.slice(head[0].length) : text).trim();
  if (!body) return undefined;
  const about = (head && field(head[1], "description")) || body.split("\n")[0].replace(/^[#\s]+/, "");
  return { name: folder.toLowerCase(), description: about.slice(0, 300), body,
    hidden: !!head && /^(false|no|off|0)$/i.test(field(head[1], "user-invocable")) };
}

// Called by name, a skill goes out as text, so it works with every model and provider.
export const skillCommand = (skill: Skill, folder: string, from: "project" | "own" = "project"): CustomCommand => ({
  skill: from, name: skill.name, description: skill.description.slice(0, 120),
  body: `Follow the skill "${skill.name}". Its files, if it names any, are in ${folder}\n\n${skill.body}`,
});

const callable = (skill?: Skill): skill is Skill => !!skill && !skill.hidden && !(COMMANDS as readonly string[]).includes(skill.name);

export async function loadSkills(read: (action: { tool: "list" | "read"; path: string }) => Promise<string | null>) {
  const found = new Map<string, CustomCommand>();
  const lists = await Promise.all(SKILL_FOLDERS.map(path => read({ tool: "list", path }).catch(() => null)));
  const folders = lists.flatMap((names, i) => (names ?? "").split("\n").filter(n => n.endsWith("/")).slice(0, 50)
    .map(n => ({ name: n.slice(0, -1), path: SKILL_FOLDERS[i] + "/" + n.slice(0, -1) })));
  const texts = await Promise.all(folders.map(f => read({ tool: "read", path: f.path + "/SKILL.md" }).catch(() => null)));
  folders.forEach((folder, i) => {
    const skill = readSkill(folder.name, texts[i] ?? "");
    if (callable(skill) && !found.has(skill.name)) found.set(skill.name, skillCommand(skill, folder.path));
  });
  return [...found.values()];
}

// Commands and skills by name. What lies in the project wins over the user's own.
export const merged = (...lists: CustomCommand[][]) =>
  [...new Map(lists.flat().reverse().map(c => [c.name, c])).values()].sort((a, b) => a.name.localeCompare(b.name));

export const personalCommands = (skills: PersonalSkill[]) => skills.filter(s => s.enabled).flatMap(s => {
  const skill = readSkill(s.name, s.text);
  return callable(skill) ? [skillCommand(skill, s.dir, "own")] : [];
});
