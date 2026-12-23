import type { Snapshot } from "./undo";

// File contents would overflow localStorage, so undo copies live in IndexedDB.
export interface UndoRecord { id: string; sid: string; at: number; files: Snapshot[] }
const STORE = "undo", KEEP = 100;

function open(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open("neovan", 1);
    request.onupgradeneeded = () => { request.result.createObjectStore(STORE, { keyPath: "id" }); };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

async function use<T>(mode: IDBTransactionMode, job: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const db = await open();
  try {
    return await new Promise<T>((resolve, reject) => {
      const tx = db.transaction(STORE, mode), request = job(tx.objectStore(STORE));
      tx.oncomplete = () => resolve(request.result);
      tx.onerror = tx.onabort = () => reject(tx.error);
    });
  } finally { db.close(); }
}

export const saveUndo = (record: UndoRecord) => use("readwrite", store => store.put(record));
export const loadUndo = (id: string) => use<UndoRecord | undefined>("readonly", store => store.get(id));

// Copies of deleted chats go away with them, and only the newest replies keep theirs.
export async function pruneUndo(sids: Set<string>) {
  const all = await use<UndoRecord[]>("readonly", store => store.getAll());
  const kept = new Set(all.filter(r => sids.has(r.sid)).sort((a, b) => b.at - a.at).slice(0, KEEP).map(r => r.id));
  for (const { id } of all) if (!kept.has(id)) await use("readwrite", store => store.delete(id));
}
