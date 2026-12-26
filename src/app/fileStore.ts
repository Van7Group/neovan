import type { AttachedFile } from "./attachments";
import type { Block } from "../types";
import { records, type Kept } from "./store";

// Text of attached files, so a later message or a branch still has it.
const store = records<Kept & { files: AttachedFile[] }>("neovan-files", "messages", 200);
export const pruneFiles = store.prune;
const known = new Map<string, AttachedFile[]>();
// Asked for, but not stored any more.
const gone = new Set<string>();

// The stored files of all messages of a chat.
export const filesIn = (blocks?: Block[]) => (blocks ?? []).flatMap(b => b.type === "user" && b.attached ? [b.attached] : []);
export const filesOf = (id?: string) => id ? known.get(id) : undefined;

// False while the texts still have to be read from the disk.
export const filesReady = (ids: string[]) => ids.every(id => known.has(id) || gone.has(id));

export function keepFiles(sid: string, files: AttachedFile[]) {
  const id = crypto.randomUUID();
  known.set(id, files);
  void store.save({ id, sid, at: Date.now(), files }).catch(() => {});
  return id;
}

export async function loadFiles(ids: string[]) {
  await Promise.all(ids.filter(id => !known.has(id) && !gone.has(id)).map(async id => {
    const record = await store.load(id).catch(() => undefined);
    if (record) known.set(id, record.files); else gone.add(id);
  }));
}
