import { records, type Kept } from "./store";

// Pictures of pages the agent opened, JPEG in base64.
const store = records<Kept & { data: string }>("neovan-shots", "pages", 100);
export const pruneShots = store.prune;
const known = new Map<string, string>();

const url = (data: string) => "data:image/jpeg;base64," + data;

export function keepShot(sid: string, data: string) {
  const id = crypto.randomUUID();
  known.set(id, data);
  // Old ones are read from the disk again.
  if (known.size > 20) known.delete(known.keys().next().value!);
  void store.save({ id, sid, at: Date.now(), data }).catch(() => {});
  return id;
}

export async function loadShot(id: string) {
  const data = known.get(id) ?? (await store.load(id).catch(() => undefined))?.data;
  return data && url(data);
}
