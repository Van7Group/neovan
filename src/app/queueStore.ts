import type { AttachedFile } from "./attachments.ts";
import type { CustomCommand } from "./commands.ts";
import type { ImagePart } from "./protocols.ts";
import type { Quote } from "./quotes.ts";
import { records, type Kept } from "./store.ts";

// A message waiting for the reply before it. After a restart it is held: nothing goes out
// until the user says so.
export interface Waiting { text: string; historyText?: string; images?: ImagePart[]; quotes?: Quote[]; files?: AttachedFile[]; custom: CustomCommand[]; held?: boolean }
export type Queue = Record<string, Waiting[]>;

const store = records<Kept & { items: Waiting[] }>("neovan-queue", "messages", 200);
export const pruneQueue = store.prune;

// Chats whose waiting messages differ between two states.
export const changedQueues = (before: Queue, now: Queue) =>
  [...new Set([...Object.keys(before), ...Object.keys(now)])].filter(sid => before[sid] !== now[sid]);

let line: Promise<unknown> = Promise.resolve();
export function saveQueue(before: Queue, now: Queue): Promise<boolean> {
  const job = line.then(async () => {
    for (const sid of changedQueues(before, now)) {
      if (now[sid]?.length) await store.save({ id: sid, sid, at: Date.now(), items: now[sid] });
      else await store.remove(sid);
    }
    return true;
  }).catch(() => false);
  line = job;
  return job;
}

const readable = (item: Waiting) => !!item && typeof item.text === "string";
export function restoredQueue(saved: { sid: string; items: Waiting[] }[], now: Queue, chats: Set<string>): Queue {
  const next = { ...now };
  for (const { sid, items } of saved) {
    const held = chats.has(sid) && Array.isArray(items) ? items.filter(readable).map(item => ({ ...item, custom: item.custom ?? [], held: true })) : [];
    if (held.length) next[sid] = [...held, ...next[sid] ?? []];
  }
  return next;
}
export const loadQueue = () => store.all().catch(() => []);
export const releaseQueue = (queue: Queue, sid: string): Queue =>
  queue[sid] ? { ...queue, [sid]: queue[sid].map(({ held, ...item }) => item) } : queue;
