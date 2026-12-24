import { place } from "./remote.ts";

// Compact line diffs for display. Files are compared before and after a whole turn.
export type FileChange = { path: string; added: number; removed: number; lines: string[]; cut?: boolean };

const CONTEXT = 3;
const MAX_LINES = 300;
const MAX_CELLS = 4_000_000;

const split = (text: string) => {
  const lines = text.replace(/\r\n/g, "\n").split("\n");
  if (lines.at(-1) === "") lines.pop();
  return lines;
};

export function diffFile(path: string, before: string, after: string): FileChange {
  const { at: _, ...change } = diffLines(path, before, after);
  return change;
}

// Each line starts with "+", "-" or " ". "@" separates distant parts of a file.
// "at" has the number of every line: in the old file for "-", in the new one for the rest.
export function diffLines(path: string, before: string, after: string): FileChange & { at: number[] } {
  const a = split(before), b = split(after);
  let head = 0;
  while (head < a.length && head < b.length && a[head] === b[head]) head++;
  let tail = 0;
  while (tail < a.length - head && tail < b.length - head && a[a.length - 1 - tail] === b[b.length - 1 - tail]) tail++;
  const x = a.slice(head, a.length - tail), y = b.slice(head, b.length - tail);
  const middle: string[] = [];
  if (x.length * y.length > MAX_CELLS) middle.push(...x.map(l => "-" + l), ...y.map(l => "+" + l));
  else {
    const width = y.length + 1;
    const table = new Uint32Array((x.length + 1) * width);
    for (let i = x.length - 1; i >= 0; i--) for (let j = y.length - 1; j >= 0; j--) {
      table[i * width + j] = x[i] === y[j] ? table[(i + 1) * width + j + 1] + 1
        : Math.max(table[(i + 1) * width + j], table[i * width + j + 1]);
    }
    let i = 0, j = 0;
    while (i < x.length || j < y.length) {
      if (i < x.length && j < y.length && x[i] === y[j]) { middle.push(" " + x[i++]); j++; }
      else if (i < x.length && (j === y.length || table[(i + 1) * width + j] >= table[i * width + j + 1])) middle.push("-" + x[i++]);
      else middle.push("+" + y[j++]);
    }
  }
  const all = [...a.slice(Math.max(0, head - CONTEXT), head).map(l => " " + l), ...middle,
    ...a.slice(a.length - tail, a.length - tail + CONTEXT).map(l => " " + l)];
  const keep = new Set<number>();
  all.forEach((line, i) => { if (line[0] !== " ") for (let k = i - CONTEXT; k <= i + CONTEXT; k++) keep.add(k); });
  const lines: string[] = [], at: number[] = [];
  let last = -1, was = Math.max(0, head - CONTEXT), now = was;
  all.forEach((line, i) => {
    if (line[0] !== "+") was++;
    if (line[0] !== "-") now++;
    if (!keep.has(i)) return;
    if (last >= 0 && i > last + 1) { lines.push("@"); at.push(0); }
    lines.push(line.slice(0, 500));
    at.push(line[0] === "-" ? was : now);
    last = i;
  });
  return { path, added: middle.filter(l => l[0] === "+").length, removed: middle.filter(l => l[0] === "-").length,
    lines: lines.slice(0, MAX_LINES), at: at.slice(0, MAX_LINES), ...(lines.length > MAX_LINES && { cut: true }) };
}

export function relative(root: string, path: string) {
  const server = place(root);
  if (server) return path.startsWith(server.dir + "/") ? path.slice(server.dir.length + 1) : path;
  const clean = (p: string) => p.replace(/\\/g, "/").replace(/\/+$/, "");
  const base = clean(root) + "/", full = clean(path);
  return full.toLowerCase().startsWith(base.toLowerCase()) ? full.slice(base.length) : full;
}

// Several edits of one file become a single change against its first version.
export function changeLog(root: string) {
  const files = new Map<string, { path: string; before: string; after: string }>();
  return (path: string, before: string, after: string): FileChange[] => {
    const name = relative(root, path), key = place(root) ? name : name.toLowerCase();
    files.set(key, { path: name, before: files.get(key)?.before ?? before, after });
    return [...files.values()].slice(0, 50).map(f => diffFile(f.path, f.before, f.after)).filter(c => c.added || c.removed);
  };
}

export function readChanges(value: unknown): FileChange[] | undefined {
  if (!Array.isArray(value)) return;
  const rows = value.slice(0, 50).filter((c): c is FileChange => !!c && typeof c.path === "string" &&
    Number.isSafeInteger(c.added) && Number.isSafeInteger(c.removed) && Array.isArray(c.lines) &&
    c.lines.length <= MAX_LINES && c.lines.every((l: unknown) => typeof l === "string"));
  return rows.length ? rows : undefined;
}
