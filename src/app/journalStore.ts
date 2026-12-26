import { type Journal, readJournal, recorder } from "./journal";
import { records, type Kept } from "./store";

const store = records<Kept & { journal: Journal }>("neovan-journal", "replies", 300);
export const pruneJournals = store.prune;
export const saveJournal = (id: string, sid: string, journal: Journal) => store.save({ id, sid, at: journal.startedAt, journal });
export const loadJournal = async (id: string) => readJournal((await store.load(id))?.journal);

// Written once a second at most, so an answer cut off by closing the app keeps its journal too.
export function keepJournal(id: string, sid: string) {
  let latest: Journal | undefined, timer: ReturnType<typeof setTimeout> | undefined;
  const write = () => {
    clearTimeout(timer);
    timer = undefined;
    if (latest) void store.save({ id, sid, at: latest.startedAt, journal: latest }).catch(() => {});
  };
  // Closing the window right after a reply still starts the last write.
  window.addEventListener("pagehide", write);
  const log = recorder(journal => { latest = journal; timer ??= setTimeout(write, 1000); });
  return { ...log, end: (...how: Parameters<typeof log.end>) => { log.end(...how); write(); window.removeEventListener("pagehide", write); } };
}
