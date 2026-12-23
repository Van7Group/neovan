import { useRef, useEffect, useMemo, useState, useSyncExternalStore } from "react";
import { useRatings } from "./useRatings";
import { defaultLocalModel, freeModel } from "./providerList";
import { limitedUntil, type Limits } from "./fallback";
import { spareModels, teamModels, type TeamChoice } from "./ratings";
import { invoke } from "@tauri-apps/api/core";
import { isTauri } from "./updates";
import { startupProfile, type EngineStage, engineFailure, localCatalog, stopLocal } from "./localOpenCode";
import { chatModels } from "./provider";
import { recordTurn, type ProfileUsage } from "./profileUsage";
import { ProviderStore, type Outcome } from "./providerStore";

// Local route pauses ("profile:model" -> reset time) survive a restart, so a
// route the provider already limited is not retried first after relaunch.
// Only final attempt outcomes are written (see recordLocal), never the
// provisional in-flight holds withCandidates uses against parallel races.
const LOCAL_LIMITS_KEY = "neovan.localLimits.v1";
function loadLocalLimits(): Limits {
  const limits: Limits = new Map();
  try {
    const saved = JSON.parse(localStorage.getItem(LOCAL_LIMITS_KEY) ?? "{}") as Record<string, unknown>;
    const now = Date.now();
    for (const [key, until] of Object.entries(saved)) {
      if (/^\d+:.+/.test(key) && typeof until === "number" && Number.isFinite(until) && until > now) {
        limits.set(key, until);
      }
    }
  } catch { /* start with no remembered pauses */ }
  return limits;
}

export function useProvider(working: boolean) {
  const [store] = useState(() => new ProviderStore());
  const { connections, saveFailed } = useSyncExternalStore(store.subscribe, store.snapshot);
  const [now, setNow] = useState(Date.now);
  const [keyId, setKeyId] = useState(() => {
    const saved = localStorage.getItem("neovan-chat-key");
    return connections.find(c => c.record.id === saved)?.record.id ?? "";
  });
  const [choice, selectModel] = useState(() => localStorage.getItem("neovan-model") ?? "");
  const [localModels, setLocalModels] = useState<ReturnType<typeof chatModels>>([]);
  const [localChoice, setLocalChoice] = useState("");
  const [engineStage, setStage] = useState<EngineStage>();
  const checkingLocal = !!engineStage;
  const [localFailed, setFailed] = useState<ReturnType<typeof engineFailure> | "localFailed">();
  const local = localModels.length > 0;
  const [profile, setProfile] = useState(() => {
    const id = Number(localStorage.getItem("neovan.lastProfile"));
    return Number.isInteger(id) && id > 0 && id <= 255 ? id : 0;
  });
  const [profiles, setProfiles] = useState<number[]>([]);
  const choices = useRef(new Map<number, string>());
  const [usage, setUsage] = useState<Record<number, ProfileUsage>>(() => {
    try {
      const rows: Record<string, ProfileUsage> = JSON.parse(localStorage.getItem("neovan.activity.v1") ?? "{}");
      return Object.fromEntries(Object.entries(rows).filter(([id, row]) =>
        /^\d+$/.test(id) && row && (["sent","completed","stopped","failed","limited"] as const).every(k =>
          Number.isSafeInteger(rows[id][k]) && rows[id][k] >= 0)));
    } catch { return {}; }
  });
  useEffect(() => {
    try { localStorage.setItem("neovan.activity.v1", JSON.stringify(usage)); } catch { /* in memory */ }
  }, [usage]);
  const limits = useRef<Limits>(loadLocalLimits());
  // Providers connected with the user's own key. Keys themselves never come back here.
  const [providerIds, setProviderIds] = useState<string[]>([]);
  const [providerCounts, setProviderCounts] = useState<Record<string, number>>({});
  const refreshProviderCounts = async () => {
    if (!isTauri()) return;
    try {
      const counts = await invoke<Record<string, number>>("provider_counts");
      if (counts && typeof counts === "object") setProviderCounts(counts);
    } catch { /* counts are decoration; the engine still gets its key */ }
  };
  useEffect(() => { void refreshProviderCounts(); }, []);
  // A profile created and signed in from Settings joins rotation at once,
  // without waiting for the next app start to rediscover it.
  const refreshProfiles = async (extra?: number) => {
    if (!isTauri()) return;
    try {
      const ids = await invoke<number[]>("opencode_profiles");
      if (Array.isArray(ids)) {
        setProfiles(prev => [...new Set([...(extra === undefined ? [] : [extra]), ...ids, ...prev])]);
        return;
      }
    } catch { /* fall through to the explicit id */ }
    if (extra !== undefined) setProfiles(prev => prev.includes(extra) ? prev : [...prev, extra]);
  };
  // Rotation runs attempts on other profiles: count each against the one that ran it.
  const recordLocal = (model: string, outcome: Outcome, atProfile = profile) => {
    const at = Date.now();
    setUsage(old => ({...old, [atProfile]: recordTurn(old[atProfile], outcome, model, at)}));
    const key = atProfile + ":" + model;
    const until = limitedUntil(outcome, at);
    if (until !== undefined) limits.current.set(key, until);
    // Persist only final outcomes, and only in storage: the in-memory holds
    // of parallel attempts belong to withCandidates and must stay untouched.
    try {
      const saved = JSON.parse(localStorage.getItem(LOCAL_LIMITS_KEY) ?? "{}") as Record<string, unknown>;
      if (until === undefined) delete saved[key];
      else saved[key] = until;
      for (const [savedKey, savedUntil] of Object.entries(saved)) {
        if (typeof savedUntil !== "number" || savedUntil <= at) delete saved[savedKey];
      }
      localStorage.setItem(LOCAL_LIMITS_KEY, JSON.stringify(saved));
    } catch { /* pauses stay in memory */ }
    // The bundled engine holds one key per provider at a time. When an attempt
    // on a connected provider is limited (or never started), advance to the
    // next stored key so the next engine launch uses a different account.
    // Running engines keep the key they started with.
    const owner = model.split("/")[0];
    if (isTauri() && owner && owner !== "opencode" && providerIds.includes(owner)
      && (until !== undefined || outcome === "unavailable")) {
      void invoke("provider_advance_key", { id: owner }).catch(() => {});
    }
  };
  const chooseLocal = (value: string) => {
    choices.current.set(profile, value);
    try { localStorage.setItem("neovan.acpModel." + profile, value); } catch { /* in memory */ }
    setLocalChoice(value);
  };
  const [retry, setRetry] = useState<number>();
  const connecting = useRef(false);
  const toggleLocal = async (target: number, automatic = false, renew = false) => {
    if (connecting.current) return;
    if (working || checkingLocal) return;
    setRetry(undefined);
    if (local && profile === target && !renew) {
      if (automatic) return;
      stopLocal();
      setFailed(undefined);
      setLocalModels([]);
      setLocalChoice("");
      try { localStorage.setItem("neovan.acpConnected","0"); } catch { /* in memory */ }
      return;
    }
    connecting.current = true;
    if (!local) setProfile(target);
    setStage("enginePrepare");
    setFailed(undefined);
    try {
      const list = (await localCatalog(target, setStage)).map(m => ({ ...m, free: freeModel(m.id) }));
      if (!list.length) throw Error("empty");
      setProfile(target);
      try { localStorage.setItem("neovan.lastProfile", String(target)); localStorage.setItem("neovan.acpConnected","1"); } catch { /* in memory */ }
      setProfiles(prev => prev.includes(target) ? prev : [...prev, target]);
      setLocalModels(list);
      const saved = choices.current.get(target) ?? localStorage.getItem("neovan.acpModel." + target);
      setLocalChoice(defaultLocalModel(list, saved));
    } catch (error) {
      const reason = engineFailure(error);
      setFailed(reason ?? "localFailed");
      if (automatic && reason) setRetry(target);
    } finally { connecting.current = false; setStage(undefined); }
  };
  // Adding a key appends it to that provider's stored keys; removing deletes all.
  const setProviderKey = async (id: string, key: string | null): Promise<string | undefined> => {
    if (working || checkingLocal || connecting.current) return "busy";
    try { setProviderIds(await invoke<string[]>("provider_key", { id, key })); }
    catch (error) { return String(error); }
    await refreshProviderCounts();
    await toggleLocal(profile, false, true);
  };
  useEffect(() => {
    if (!isTauri()) return;
    let active = true;
    void (async () => {
      let ids = await invoke<string[]>("provider_ids");
      if (!Array.isArray(ids)) return;
      // Move keys saved by earlier versions out of the interface storage, one per provider.
      let moved = false;
      for (const { record } of connections) {
        if (!record.provider || !["openai", "groq", "openrouter"].includes(record.provider) || ids.includes(record.provider)) continue;
        ids = await invoke<string[]>("provider_key", { id: record.provider, key: record.secret });
        store.remove(record.id);
        moved = true;
      }
      if (!active) return;
      setProviderIds(ids);
      if (moved && !local && !connecting.current) void toggleLocal(profile, true, true);
    })().catch(() => { /* settings show the current state */ });
    return () => { active = false; };
  }, []);
  useEffect(() => {
    if (!isTauri()) return;
    const preference = localStorage.getItem("neovan.acpConnected");
    if (preference === "0") return;
    let active = true;
    void invoke<number[]>("opencode_profiles").then(ids => {
      if (!active || !Array.isArray(ids)) return;
      setProfiles(ids);
      const target = startupProfile(ids, profile, preference, connections.length > 0);
      if (target !== undefined) void toggleLocal(target, true);
    }).catch(() => { if (active) setFailed("localFailed"); });
    return () => { active = false; };
  }, []);
  // Retry only discovery, never a model prompt or a rate-limited response.
  useEffect(() => {
    if (retry === undefined || working || checkingLocal || local) return;
    const timer = window.setTimeout(() => { void toggleLocal(retry); }, 30000);
    return () => window.clearTimeout(timer);
  }, [retry, working, checkingLocal, local]);
  useEffect(() => local || checkingLocal ? undefined : store.start(), [store, local, checkingLocal]);
  useEffect(() => {
    try {
      localStorage.setItem("neovan-model", choice);
      localStorage.setItem("neovan-chat-key", keyId);
    } catch { /* preferences are optional */ }
  }, [choice, keyId]);

  // Recompute availability when the next pause expires.
  useEffect(() => {
    const current = Date.now();
    const expiries = connections.flatMap(({ record }) => [
      record.cooldownUntil, ...Object.values(record.modelPauses ?? {}).map(p => p.until),
    ]).filter(t => t > now);
    if (!expiries.length) return;
    const timer = setTimeout(() => setNow(Date.now()), Math.min(2_147_483_647, Math.min(...expiries) - current + 20));
    return () => clearTimeout(timer);
  }, [connections, now]);

  const scoped = useMemo(() => connections.filter(c => !keyId || c.record.id === keyId), [connections, keyId]);
  const direct = useMemo(() => chatModels(scoped, Date.now()), [scoped, now]);
  const models = local ? localModels : direct;
  const selected = checkingLocal ? undefined : models.find(m => m.value === (local ? localChoice : choice));
  const ratings = useRatings(working);
  const [teamChoice, setTeamChoice] = useState<TeamChoice>(() => {
    try {
      const saved = JSON.parse(localStorage.getItem("neovan.teamModels") ?? "{}") as TeamChoice;
      return { lead: typeof saved?.lead === "string" ? saved.lead : undefined,
        worker: typeof saved?.worker === "string" ? saved.worker : undefined };
    } catch { return {}; }
  });
  const chooseTeam = (role: keyof TeamChoice, value?: string) => {
    const next = { ...teamChoice, [role]: value };
    try { localStorage.setItem("neovan.teamModels", JSON.stringify(next)); } catch { /* in memory */ }
    setTeamChoice(next);
  };
  const team = local && selected ? teamModels(models, selected, ratings.scores, teamChoice) : undefined;
  const spare = local ? spareModels(models, ratings.scores) : [];
  // Pauses reported by the providers. Local keys are "profile:model", so one
  // shared map serves every profile in a rotation; final pauses are persisted
  // in recordLocal, provisional holds are not.
  const limitsOf = (): Limits => limits.current;
  const loading = scoped.some(c => c.refreshing);
  const remove = (id: string) => {
    if (id === keyId) {
      setKeyId("");
      selectModel("");
    }
    store.remove(id);
  };
  return { spare, limitsOf, providerIds, providerCounts, setProviderKey, refreshProfiles, ratings, team, teamChoice, chooseTeam, store, saveFailed, connections, scoped, models, keyId, setKeyId, selected, usage, recordLocal, selectModel: local ? chooseLocal : selectModel, loading, remove,
    local, profile, profiles, working, toggleLocal, checkingLocal, engineStage, localFailed };
}

export type Provider = ReturnType<typeof useProvider>;
