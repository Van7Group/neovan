import { useRef, useEffect, useMemo, useState, useSyncExternalStore } from "react";
import { useRatings } from "./useRatings";
import { defaultLocalModel } from "./providerList";
import { priced, type Prices } from "./prices";
import { limitedUntil, retryDelay, type Limits } from "./fallback";
import { spareModels, teamModels, type TeamChoice } from "./ratings";
import { invoke } from "@tauri-apps/api/core";
import { isTauri } from "./updates";
import { moveKeys } from "./moveKeys";
import { record } from "./diagnostics";
import { startupProfile, type EngineStage, engineFailure, localCatalog, stopLocal, setKeyCounts } from "./localOpenCode";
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

export interface OwnServer { name: string; base: string; models: number }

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
      if (counts && typeof counts === "object") { setProviderCounts(counts); setKeyCounts(counts); }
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
  };
  const chooseLocal = (value: string) => {
    choices.current.set(profile, value);
    try { localStorage.setItem("neovan.acpModel." + profile, value); } catch { /* in memory */ }
    setLocalChoice(value);
  };
  const [retry, setRetry] = useState<number>();
  // Failed starts in a row. Each one makes the next wait longer.
  const misses = useRef(0);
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
      const [found, prices] = await Promise.all([localCatalog(target, setStage),
        invoke<Prices>("model_prices", { refresh: false }).catch((): Prices => ({}))]);
      const list = priced(found, prices ?? {});
      if (!list.length) throw Error("empty");
      misses.current = 0;
      setProfile(target);
      try { localStorage.setItem("neovan.lastProfile", String(target)); localStorage.setItem("neovan.acpConnected","1"); } catch { /* in memory */ }
      setProfiles(prev => prev.includes(target) ? prev : [...prev, target]);
      setLocalModels(list);
      // The saved prices are enough to start. Newer ones only change the labels.
      void invoke<Prices>("model_prices", { refresh: true }).then(now => { if (now) setLocalModels(old => priced(old, now)); }).catch(() => { /* labels stay */ });
      const saved = choices.current.get(target) ?? localStorage.getItem("neovan.acpModel." + target);
      setLocalChoice(defaultLocalModel(list, saved));
    } catch (error) {
      const reason = engineFailure(error);
      setFailed(reason ?? "localFailed");
      record("engine", reason ?? "localFailed", undefined, target);
      if (automatic) { misses.current++; setRetry(target); }
    } finally { connecting.current = false; setStage(undefined); }
  };
  // Adding a key appends it to that provider's stored keys; removing deletes all.
  const setProviderKey = async (id: string, key: string | null): Promise<string | undefined> => {
    if (working || checkingLocal || connecting.current) return "busy";
    try { setProviderIds(await invoke<string[]>("provider_key", { id, key })); }
    catch (error) { return String(error); }
    await refreshProviderCounts();
    if (key === null) await refreshServers();
    await toggleLocal(profile, false, true);
  };
  const [servers, setServers] = useState<Record<string, OwnServer>>({});
  const refreshServers = async () => {
    if (!isTauri()) return;
    try { setServers(await invoke<Record<string, OwnServer>>("servers") ?? {}); } catch { /* names are decoration */ }
  };
  useEffect(() => { void refreshServers(); }, []);
  // The number of models found, or a word for what went wrong.
  const useServer = async (command: "server_add" | "server_refresh", args: Record<string, string | undefined>): Promise<number | string> => {
    if (working || checkingLocal || connecting.current) return "busy";
    let count: number;
    try {
      count = await invoke<number>(command, args);
      setProviderIds(await invoke<string[]>("provider_ids"));
    } catch (error) { return String(error); }
    await Promise.all([refreshProviderCounts(), refreshServers()]);
    await toggleLocal(profile, false, true);
    return count;
  };
  const addServer = (address: string, key?: string, model?: string) => useServer("server_add", { address, key, model });
  const refreshServer = (id: string) => useServer("server_refresh", { id });
  useEffect(() => {
    if (!isTauri()) return;
    let active = true;
    void (async () => {
      const ids = await invoke<string[]>("provider_ids");
      if (!Array.isArray(ids)) return;
      setProviderIds(ids);
      const moved = await moveKeys(connections.map(c => c.record), (id, key) => invoke<string[]>("provider_key", { id, key }), id => store.remove(id));
      if (!active) return;
      if (moved) { setProviderIds(moved); void refreshProviderCounts(); }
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
    const again = () => { void toggleLocal(retry, true); };
    const timer = window.setTimeout(again, retryDelay(misses.current));
    // After sleep or a start together with Windows the network comes a little later.
    window.addEventListener("online", again);
    return () => { window.clearTimeout(timer); window.removeEventListener("online", again); };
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
  return { spare, limitsOf, providerIds, providerCounts, setProviderKey, servers, addServer, refreshServer, refreshProfiles, ratings, team, teamChoice, chooseTeam, store, saveFailed, connections, scoped, models, keyId, setKeyId, selected, usage, recordLocal, selectModel: local ? chooseLocal : selectModel, loading, remove,
    local, profile, profiles, working, toggleLocal, checkingLocal, engineStage, localFailed };
}

export type Provider = ReturnType<typeof useProvider>;
