// Undo for the files an agent edited. Contents are read from the disk right before and
// right after each edit, so line endings and later edits by the user are never guessed.
export interface Snapshot {
  path: string;
  // null means the file did not exist.
  before: string | null;
  after: string | null;
  // Not text, too large, or changed by someone else between two agent edits.
  blocked?: boolean;
}
export type UndoAction =
  | { tool: "read"; path: string }
  | { tool: "write"; path: string; before: string | null; content: string }
  | { tool: "remove"; path: string; before: string };
type Act = (action: UndoAction) => Promise<string | null>;
export type UndoResult = { ok: true } | { ok: false; conflicts?: string[]; error?: string };

export function recorder(read: (path: string) => Promise<string | null>,
  saved: Snapshot[] | Promise<Snapshot[]> = [], changed?: (files: Snapshot[]) => void, exact = false) {
  // Windows treats A.txt and a.txt as one file, a server does not.
  const id = (path: string) => exact ? path : path.toLowerCase();
  const files = new Map<string, Snapshot>();
  // Approved edits whose end was not seen yet (Stop can cut them off).
  const open = new Map<string, string>();
  const look = async (path: string) => {
    try { return await read(path); } catch { return undefined; }
  };
  const list = () => [...files.values()].filter(f => f.blocked || f.before !== f.after).map(f => ({ ...f }));
  // One disk operation at a time, in the order the edits happened.
  let queue: Promise<void> = Promise.resolve(saved)
    .then(all => { for (const f of all) files.set(id(f.path), { ...f }); }).catch(() => {});
  const run = (job: () => Promise<void>) => queue = queue.then(job).catch(() => {});
  const finish = async (paths: string[]) => {
    for (const path of paths) {
      const file = files.get(id(path));
      open.delete(id(path));
      if (!file) continue;
      const text = await look(path);
      if (text === undefined) file.blocked = true; else file.after = text;
    }
    changed?.(list());
  };
  return {
    files: list,
    before: (paths: string[]) => run(async () => {
      for (const path of paths) {
        const key = id(path), old = files.get(key), text = await look(path);
        if (!old) files.set(key, { path, before: text ?? null, after: text ?? null, ...(text === undefined && { blocked: true }) });
        else if (text === undefined || text !== old.after) old.blocked = true;
        open.set(key, path);
      }
    }),
    after: (paths: string[]) => run(() => finish(paths)),
    // Edits that were already made, with both texts known.
    add: (made: Snapshot[]) => run(async () => {
      for (const file of made) {
        const old = files.get(id(file.path));
        if (!old) files.set(id(file.path), { ...file });
        else if (file.blocked || file.before !== old.after) old.blocked = true;
        else old.after = file.after;
      }
      if (made.length) changed?.(list());
    }),
    settle: () => run(async () => { if (open.size) await finish([...open.values()]); }),
  };
}

function step(path: string, from: string | null, to: string | null): UndoAction {
  return to === null ? { tool: "remove", path, before: from! } : { tool: "write", path, before: from, content: to };
}

// All files or none. Every file must still hold exactly what the agent left there
// (or, for redo, what undo restored). The native side checks it once more on writing.
export async function applyUndo(all: Snapshot[], act: Act, redo = false): Promise<UndoResult> {
  const moves = all.filter(f => !f.blocked && f.before !== f.after)
    .map(f => ({ path: f.path, from: redo ? f.before : f.after, to: redo ? f.after : f.before }));
  const conflicts: string[] = [];
  for (const { path, from } of moves) {
    const now = await act({ tool: "read", path }).catch(() => undefined);
    if (now !== from) conflicts.push(path);
  }
  if (conflicts.length) return { ok: false, conflicts };
  const done: typeof moves = [];
  try {
    for (const move of moves) {
      await act(step(move.path, move.from, move.to));
      done.push(move);
    }
    return { ok: true };
  } catch (error) {
    const stuck: string[] = [];
    for (const { path, from, to } of done.reverse()) await act(step(path, to, from)).catch(() => { stuck.push(path); });
    return { ok: false, error: [String(error), ...stuck].join(", ") };
  }
}
