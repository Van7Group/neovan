import type { AttachedFile } from "./attachments";
import { records, type Kept } from "./store";

// Text of attached files, so a later message or a branch still has it.
const store = records<Kept & { files: AttachedFile[] }>("neovan-files", "messages", 200);
export const pruneFiles = store.prune;
const known = new Map<string, AttachedFile[]>();

export const filesOf = (id?: string) => id ? known.get(id) : undefined;

export function keepFiles(sid: string, files: AttachedFile[]) {
  const id = crypto.randomUUID();
  known.set(id, files);
  void store.save({ id, sid, at: Date.now(), files }).catch(() => {});
  return id;
}

export async function loadFiles(ids: string[]) {
  await Promise.all(ids.filter(id => !known.has(id)).map(async id => {
    const record = await store.load(id).catch(() => undefined);
    if (record) known.set(id, record.files);
  }));
}
