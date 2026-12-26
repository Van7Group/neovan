// Records too large for localStorage. Each kind has a database of its own.
export interface Kept { id: string; sid: string; at: number }

export function records<T extends Kept>(database: string, store: string, keep: number) {
  const open = () => new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open(database, 1);
    request.onupgradeneeded = () => { request.result.createObjectStore(store, { keyPath: "id" }); };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
  const use = async <R>(mode: IDBTransactionMode, job: (store: IDBObjectStore) => IDBRequest<R>): Promise<R> => {
    const db = await open();
    try {
      return await new Promise<R>((resolve, reject) => {
        const tx = db.transaction(store, mode), request = job(tx.objectStore(store));
        tx.oncomplete = () => resolve(request.result);
        tx.onerror = tx.onabort = () => reject(tx.error);
      });
    } finally { db.close(); }
  };
  return {
    save: (record: T) => use("readwrite", s => s.put(record)),
    load: (id: string) => use<T | undefined>("readonly", s => s.get(id)),
    all: () => use<T[]>("readonly", s => s.getAll()),
    remove: (id: string) => use("readwrite", s => s.delete(id)),
    // Records of deleted chats go away with them, and only the newest replies keep theirs.
    async prune(sids: Set<string>) {
      const all = await use<T[]>("readonly", s => s.getAll());
      const kept = new Set(all.filter(r => sids.has(r.sid)).sort((a, b) => b.at - a.at).slice(0, keep).map(r => r.id));
      for (const { id } of all) if (!kept.has(id)) await use("readwrite", s => s.delete(id));
    },
  };
}
