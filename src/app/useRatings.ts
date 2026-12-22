import { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { baseline, downloadRatings, publicRatings, readRatings } from "./ratings";
import { isTauri } from "./updates";

const CACHE = "neovan.aa.index.v1";
const PUBLIC_ATTEMPT = "neovan.aa.publicAttempt";
const RETRY_NETWORK = "neovan.aa.networkRetry";
const NEXT = "neovan.aa.retry";
const DAY = 86_400_000;
type Status = "aaAuth" | "aaOffline" | "aaStorage" | "aaLimit" | "aaUpdating";

export function useRatings(working: boolean) {
  const [snapshot, setSnapshot] = useState(() => readRatings(localStorage.getItem(CACHE)));
  const [configured, setConfigured] = useState<boolean>();
  const [status, setStatus] = useState<Status>();
  const locked = useRef(false);
  const [blocked, setBlocked] = useState(() => Number(localStorage.getItem(NEXT)) || 0);
  const [time, setTime] = useState(Date.now);
  const limited = blocked > time;

  useEffect(() => {
    if (!isTauri()) return;
    let active = true;
    void invoke<boolean>("aa_configured").then(ok => {
      if (active) setConfigured(ok === true);
    }).catch(() => { if (active) { setConfigured(false); setStatus("aaStorage"); } });
    return () => { active = false; };
  }, []);

  async function refresh(key?: string) {
    if (locked.current || working || limited || configured === undefined) return false;
    locked.current = true;
    setStatus("aaUpdating");
    try {
      const useKey = configured || !!key;
      if (!useKey) {
        localStorage.removeItem(RETRY_NETWORK);
        localStorage.setItem(PUBLIC_ATTEMPT, String(Date.now()));
      }
      const next = useKey
        ? await downloadRatings(page => invoke("aa_page", { page, key: key ?? null }))
        : publicRatings(await invoke<string>("aa_leaderboard"));
      if (key) {
        await invoke("aa_key", {key});
        setConfigured(true);
      }
      localStorage.setItem(CACHE, JSON.stringify(next));
      localStorage.removeItem(NEXT);
      setSnapshot(next);
      setStatus(undefined);
      setBlocked(0);
      return true;
    } catch (error) {
      const limit = /^limited:(\d+)$/.exec(String(error));
      const issue = limit ? "aaLimit" : error === "auth" ? "aaAuth"
        : error === "storage" || error instanceof DOMException ? "aaStorage" : "aaOffline";
      setStatus(issue);
      if (!configured && !key && error === "network") {
        try { localStorage.setItem(RETRY_NETWORK, "1"); } catch { /* retain daily interval */ }
      }
      if (limit) {
        const until = Date.now() + Math.max(60, Number(limit[1])) * 1000;
        setBlocked(until);
        try { localStorage.setItem(NEXT, String(until)); } catch { /* in memory */ }
      }
      return false;
    } finally { locked.current = false; }
  }

  useEffect(() => {
    if (configured === undefined) return;
    const wake = () => setTime(Date.now());
    const timer = window.setInterval(wake, 60_000);
    window.addEventListener("online", wake);
    return () => { window.clearInterval(timer); window.removeEventListener("online", wake); };
  }, [configured, limited]);

  const lastAttempt = useRef(0);
  useEffect(() => {
    if (configured === undefined || working || limited || status === "aaUpdating" || (configured && status === "aaAuth") ||
        time - (snapshot?.updated ?? 0) < DAY || time - lastAttempt.current < 3_600_000) return;
    if (!configured) {
      const attempt = Number(localStorage.getItem(PUBLIC_ATTEMPT));
      const interval = localStorage.getItem(RETRY_NETWORK) ? 3_600_000 : DAY;
      if (attempt <= time && time - attempt < interval) return;
    }
    lastAttempt.current = time;
    void refresh();
  }, [configured, working, time, snapshot, limited, status]);

  async function remove() {
    if (locked.current || working) return;
    locked.current = true;
    try {
      await invoke("aa_key", {key: null});
      setConfigured(false);
      setStatus(undefined);
    } catch { setStatus("aaStorage"); }
    finally { locked.current = false; }
  }

  // Never change the assigned models or permission scope during a run.
  const [scores, setScores] = useState(() => ({...baseline, ...snapshot?.scores}));
  useEffect(() => { if (!working) setScores({...baseline, ...snapshot?.scores}); }, [working, snapshot]);
  return { scores, configured, snapshot, refresh, remove, limited, blocked,
    status: limited ? "aaLimit" as const : status === "aaLimit" ? undefined : status };
}
