import { useEffect, useMemo, useState, useSyncExternalStore } from "react";
import { chatModels } from "./provider";
import { ProviderStore } from "./providerStore";

export function useProvider() {
  const [store] = useState(() => new ProviderStore());
  const { connections, saveFailed } = useSyncExternalStore(store.subscribe, store.snapshot);
  const [now, setNow] = useState(Date.now);
  const [keyId, setKeyId] = useState(() => {
    const saved = localStorage.getItem("neovan-chat-key");
    return connections.find(c => c.record.id === saved)?.record.id ?? "";
  });
  const [choice, selectModel] = useState(() => localStorage.getItem("neovan-model") ?? "");
  useEffect(() => store.start(), [store]);
  useEffect(() => {
    try {
      localStorage.setItem("neovan-model", choice);
      localStorage.setItem("neovan-chat-key", keyId);
    } catch { /* preferences are optional */ }
  }, [choice, keyId]);

  // Recompute availability when the next pause expires.
  useEffect(() => {
    const current = Date.now();
    const expiries = connections.map(c => c.record.cooldownUntil).filter(t => t > now);
    if (!expiries.length) return;
    const timer = setTimeout(() => setNow(Date.now()), Math.min(2_147_483_647, Math.min(...expiries) - current + 20));
    return () => clearTimeout(timer);
  }, [connections, now]);

  const scoped = useMemo(() => connections.filter(c => !keyId || c.record.id === keyId), [connections, keyId]);
  const models = useMemo(() => chatModels(scoped, Date.now()), [scoped, now]);
  const selected = models.find(m => m.value === choice);
  const loading = scoped.some(c => c.refreshing);
  const remove = (id: string) => {
    if (id === keyId) {
      setKeyId("");
      selectModel("");
    }
    store.remove(id);
  };
  return { store, saveFailed, connections, scoped, models, keyId, setKeyId, selected, selectModel, loading, remove };
}

export type Provider = ReturnType<typeof useProvider>;
