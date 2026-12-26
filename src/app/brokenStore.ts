import { records, type Kept } from "./store";

// A damaged workspace is kept as it was before the repaired one is saved over it.
const store = records<Kept & { raw: string }>("neovan-broken", "workspaces", 3);
export const keepBroken = (raw: string) => store.save({ id: new Date().toISOString(), sid: "", at: Date.now(), raw })
  .then(() => store.prune(new Set([""])));
