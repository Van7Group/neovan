import { records, type Kept } from "./store";
import type { Snapshot } from "./undo";

// File contents would overflow localStorage, so undo copies live in IndexedDB.
export interface UndoRecord extends Kept { files: Snapshot[] }
const store = records<UndoRecord>("neovan", "undo", 100);
export const saveUndo = store.save, loadUndo = store.load, pruneUndo = store.prune;
