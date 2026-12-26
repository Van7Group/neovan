import { records, type Kept } from "./store.ts";

// Files and pictures of messages that are not sent yet, by chat. They outlive another chat
// being opened and a restart, like the text of the draft does.
type Store = Pick<ReturnType<typeof records<Kept & { files: File[] }>>, "save" | "load" | "remove">;
// The content of a larger file is never read, only its name goes along.
const LARGE = 20_000_000;
const NONE: File[] = [];

export function draftFiles(store: Store) {
  const known = new Map<string, File[]>(), loaded = new Set<string>(), sending = new Set<string>();
  const listeners = new Set<() => void>();
  let queue: Promise<unknown> = Promise.resolve();
  const tell = () => { for (const listener of listeners) listener(); };
  // One write at a time, so an older state never lands on a newer one.
  const write = (sid: string): Promise<boolean> => {
    const job = queue.then(async () => {
      const files = known.get(sid) ?? NONE;
      if (!files.length) await store.remove(sid);
      else await store.save({ id: sid, sid, at: Date.now(), files: files.map(f => f.size > LARGE ? new File([], f.name, { type: "application/octet-stream" }) : f) });
      return true;
    }).catch(() => false);
    queue = job;
    return job;
  };
  // False when they could not be saved. They stay in the message box until the app closes.
  const set = (sid: string, change: (files: File[]) => File[]) => {
    const old = known.get(sid) ?? NONE, next = change(old);
    if (next === old) return Promise.resolve(true);
    known.set(sid, next.length ? next : NONE);
    tell();
    return write(sid);
  };
  return {
    subscribe(listener: () => void) { listeners.add(listener); return () => { listeners.delete(listener); }; },
    of: (sid: string) => known.get(sid) ?? NONE,
    // A chat whose files are being read for sending. True also after another chat was opened.
    sending: (sid: string) => sending.has(sid),
    setSending(sid: string, on: boolean) { if (on) sending.add(sid); else sending.delete(sid); tell(); },
    set,
    async load(sid: string) {
      if (loaded.has(sid)) return;
      loaded.add(sid);
      const saved = await store.load(sid).catch(() => undefined);
      if (saved?.files?.length) await set(sid, files => [...saved.files, ...files]);
    },
  };
}

const store = records<Kept & { files: File[] }>("neovan-drafts", "files", 200);
export const drafting = draftFiles(store);
export const pruneDraftFiles = store.prune;
