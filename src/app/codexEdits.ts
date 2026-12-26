import { diffFile, relative, type FileChange } from "./diff.ts";
import type { Snapshot } from "./undo.ts";

// One file of an edit as Codex reports it. The text of an added or a deleted file comes whole, an update as a diff.
export interface CodexEdit {
  path: string;
  kind: { type: "add" | "delete" | "update"; move_path?: string | null };
  diff: string;
  // What stood at the new place before: null for no file, nothing when it could not be read.
  old?: string | null;
}

type Hunk = { at: number; now: number; lines: string[] };
// The counts in the headers say where a part ends, so a line of a file is never taken for a header.
function hunks(diff: string): Hunk[] | undefined {
  const all = diff.split("\n"), found: Hunk[] = [];
  for (let i = 0; i < all.length;) {
    const head = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(all[i++]);
    if (!head) continue;
    let old = Number(head[2] ?? 1), now = Number(head[4] ?? 1);
    const lines: string[] = [];
    for (; i < all.length && (old > 0 || now > 0 || all[i][0] === "\\"); i++) {
      if (all[i][0] === "-") old--;
      else if (all[i][0] === "+") now--;
      else if (all[i][0] !== "\\") { old--; now--; }
      lines.push(all[i] || " ");
    }
    if (old || now) return;
    found.push({ at: Number(head[3]), now: Number(head[4] ?? 1), lines });
  }
  return found;
}

// The text before an update, made from the text after it. Undefined when the file does not hold the update.
export function rewind(after: string, diff: string): string | undefined {
  const all = hunks(diff);
  if (!all) return;
  const lines = after.match(/[^\n]*\n|[^\n]+$/g) ?? [];
  let out = "", done = 0;
  for (const hunk of all) {
    // A part without new lines names the line before it.
    const start = hunk.now ? hunk.at - 1 : hunk.at;
    if (start < done || start > lines.length) return;
    out += lines.slice(done, start).join("");
    done = start;
    for (let i = 0; i < hunk.lines.length; i++) {
      const line = hunk.lines[i];
      if (line[0] === "\\") continue;
      const text = line.slice(1) + (hunk.lines[i + 1]?.[0] === "\\" ? "" : "\n");
      if (line[0] !== "-" && lines[done++] !== text) return;
      if (line[0] !== "+") out += text;
    }
  }
  return out + lines.slice(done).join("");
}

// Copies for undo after a turn. Its edits are taken back one by one from what is on the disk now.
export async function snapshots(root: string, edits: CodexEdit[], read: (path: string) => Promise<string | null>): Promise<Snapshot[]> {
  const files = new Map<string, Snapshot>();
  const open = async (path: string) => {
    const name = relative(root, path), key = name.toLowerCase();
    let file = files.get(key);
    if (!file) {
      try { const text = await read(name); file = { path: name, before: text, after: text }; }
      catch { file = { path: name, before: null, after: null, blocked: true }; }
      files.set(key, file);
    }
    return file;
  };
  const back = (file: Snapshot, was: string | null, before: string | null | undefined) => {
    if (file.before !== was || before === undefined) file.blocked = true;
    else file.before = before;
  };
  for (const edit of [...edits].reverse()) {
    const file = await open(edit.path), { type, move_path: to } = edit.kind;
    // The old text was read when the edit began. If it equals the new one, the edit may have been faster.
    const old = edit.old === edit.diff ? undefined : edit.old;
    if (type === "add") back(file, edit.diff, old);
    else if (type === "delete") back(file, null, edit.diff);
    else if (to) {
      const target = await open(to), now = target.before, text = now === null ? undefined : rewind(now, edit.diff);
      back(target, now, edit.old === now ? undefined : edit.old);
      back(file, null, text);
    } else back(file, file.before, file.before === null ? undefined : rewind(file.before, edit.diff));
  }
  return [...files.values()];
}

// The same edits for the eyes of the user.
export function shownEdit(root: string, edit: CodexEdit): FileChange {
  const { type, move_path: to } = edit.kind, path = relative(root, to || edit.path);
  if (type !== "update") return type === "add" ? diffFile(path, edit.old ?? "", edit.diff) : diffFile(path, edit.diff, "");
  const lines = (hunks(edit.diff) ?? []).flatMap((hunk, i) => [...(i ? ["@"] : []), ...hunk.lines.filter(l => l[0] !== "\\")])
    .map(l => l.replace(/\r$/, "").slice(0, 500));
  return { path, added: lines.filter(l => l[0] === "+").length, removed: lines.filter(l => l[0] === "-").length,
    lines: lines.slice(0, 300), ...(lines.length > 300 && { cut: true }) };
}

// Later edits of a file are shown below the earlier ones.
export function joinChanges(first: FileChange[], next: FileChange[]): FileChange[] {
  const files = new Map(first.map(c => [c.path.toLowerCase(), c]));
  for (const c of next) {
    const old = files.get(c.path.toLowerCase());
    const lines = old ? [...old.lines, "@", ...c.lines] : c.lines;
    files.set(c.path.toLowerCase(), old ? { path: c.path, added: old.added + c.added, removed: old.removed + c.removed,
      lines: lines.slice(0, 300), ...((old.cut || c.cut || lines.length > 300) && { cut: true }) } : c);
  }
  return [...files.values()];
}
