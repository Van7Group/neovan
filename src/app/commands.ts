import type { AutoMode } from "./automode";

// Typed at the start of a message. "new" and "undo" act on the app, the rest shape the request.
export const COMMANDS = ["plan", "team", "review", "init", "new", "undo"] as const;
export type Command = typeof COMMANDS[number];
export type AppCommand = "new" | "undo";
export const appCommand = (text: string): AppCommand | undefined =>
  text.trim() === "/new" ? "new" : text.trim() === "/undo" ? "undo" : undefined;

const REVIEW = "Review the uncommitted changes of this project. Use git status and git diff, and read the files around the changes. " +
  "Report real bugs, most serious first, with file and line and what goes wrong. Do not edit any files. Answer in the language of this conversation.";
const INIT = "Study this project and create AGENTS.md in its root, or improve the existing one without losing what it says. " +
  "Keep it short: what the project is, how to run, test and build it, its structure and the rules a new developer would not guess. " +
  "Check every command and path against the project files.";

// A command the project keeps in a file, in the format OpenCode and Claude Code share.
export type CustomCommand = { name: string; description: string; body: string; skill?: "project" | "own" };
export const COMMAND_FOLDERS = [".opencode/command", ".opencode/commands", ".claude/commands"];

export function readCommand(file: string, text: string): CustomCommand | undefined {
  const name = /^([\p{L}\p{N}_-]{1,40})\.md$/u.exec(file)?.[1].toLowerCase();
  if (!name || (COMMANDS as readonly string[]).includes(name)) return undefined;
  const head = /^\uFEFF?---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(text);
  const body = (head ? text.slice(head[0].length) : text).trim();
  if (!body) return undefined;
  const line = head && /^description:[ \t]*(.+)$/m.exec(head[1])?.[1].trim().replace(/^(["'])(.*)\1$/, "$2");
  return { name, body, description: (line || body.split("\n")[0].replace(/^[#\s]+/, "")).slice(0, 120) };
}

export async function loadCommands(read: (action: { tool: "list" | "read"; path: string }) => Promise<string | null>) {
  const found = new Map<string, CustomCommand>();
  for (const folder of COMMAND_FOLDERS) {
    const names = await read({ tool: "list", path: folder }).catch(() => null);
    for (const file of (names ?? "").split("\n").filter(n => n.endsWith(".md")).slice(0, 50)) {
      const command = readCommand(file, await read({ tool: "read", path: folder + "/" + file }).catch(() => null) ?? "");
      if (command && !found.has(command.name)) found.set(command.name, command);
    }
  }
  return [...found.values()].sort((a, b) => a.name.localeCompare(b.name));
}

// "$1" in a skill is usually part of a code sample, so only commands take numbered words.
function fill(body: string, args: string, numbered: boolean) {
  const words = [...args.matchAll(/"([^"]*)"|(\S+)/g)].map(m => m[1] ?? m[2]);
  let used = false;
  const text = body.replace(/\$(ARGUMENTS|[1-9])(?!\d)/g, (raw, key: string) => {
    if (!numbered && key !== "ARGUMENTS") return raw;
    used = true;
    return key === "ARGUMENTS" ? args : words[Number(key) - 1] ?? "";
  });
  return used || !args ? text : text + "\n\n" + args;
}

// The engine has slash commands of its own, so ours are replaced by plain words before sending.
export function expand(raw: string, custom: CustomCommand[] = []): { mode?: AutoMode; text: string; title: string } | undefined {
  const match = /^\/(plan|team|review|init)(?:\s+([\s\S]*))?$/.exec(raw.trim());
  if (!match) {
    const own = /^\/([\p{L}\p{N}_-]+)(?:\s+([\s\S]*))?$/u.exec(raw.trim());
    const command = own && custom.find(c => c.name === own[1].toLowerCase());
    return command ? { text: fill(command.body, own[2] ?? "", !command.skill), title: raw.trim() } : undefined;
  }
  const [, name, rest = ""] = match;
  const title = rest || raw.trim();
  if (name === "plan") return { mode: "plan", title,
    text: "Write a plan only, change nothing yet.\n\n" + (rest || "Plan what we discussed above.") };
  if (name === "team") return { mode: "team", title, text: rest || "Do what we discussed above." };
  return { mode: "chat", title, text: (name === "review" ? REVIEW : INIT) + (rest && "\n\n" + rest) };
}

export type Completion = { kind: "command" | "file"; query: string; from: number; to: number };

// What the caret is on: a command at the very start, or an @file anywhere.
export function completion(text: string, caret: number): Completion | undefined {
  const before = text.slice(0, caret);
  const to = caret + /^\S*/.exec(text.slice(caret))![0].length;
  const command = /^\/([\p{L}\p{N}_-]*)$/u.exec(before);
  if (command) return { kind: "command", query: command[1].toLowerCase(), from: 0, to };
  const file = /(?:^|\s)@([^\s@"]*)$/.exec(before);
  return file ? { kind: "file", query: file[1], from: caret - file[1].length - 1, to } : undefined;
}

export function complete(text: string, at: Completion, value: string) {
  const word = at.kind === "command" ? "/" + value : /\s/.test(value) ? `@"${value}"` : "@" + value;
  const start = text.slice(0, at.from) + word + " ";
  return { text: start + text.slice(at.to).replace(/^ /, ""), caret: start.length };
}

export function matchFiles(files: string[], query: string, limit = 8): string[] {
  const q = query.toLowerCase();
  const rank = (path: string) => {
    const lower = path.toLowerCase(), name = lower.slice(lower.lastIndexOf("/") + 1);
    return name.startsWith(q) ? 0 : name.includes(q) ? 1 : lower.includes(q) ? 2 : 3;
  };
  return files.map(path => ({ path, at: rank(path) })).filter(f => f.at < 3)
    .sort((a, b) => a.at - b.at || a.path.length - b.path.length).slice(0, limit).map(f => f.path);
}
