import { Channel, invoke } from "@tauri-apps/api/core";
import { useCallback, useEffect, useState } from "react";
import type { Approval } from "./agent";
import type { PermissionMode } from "./access";
import type { Outcome } from "./providerStore";
import { isTauri } from "./updates";
import type { Lang } from "./i18n";
import type { FileChange } from "./diff";

export type CodexProfile = { id: string; name: string };
type CodexEvent =
  | { type: "thread"; threadId: string }
  | { type: "delta"; text: string }
  | { type: "change"; path: string; diff: string }
  | { type: "approval"; id: string; description: string; kind?: "run" | "write" | "read" }
  | { type: "done"; text?: string }
  | { type: "error"; message: string };

const labels = {
  en: ["Agent engine", "Codex profile", "No Codex profiles found", "Codex request failed", "Local folders only"],
  ru: ["Движок агента", "Профиль Codex", "Профили Codex не найдены", "Ошибка запроса Codex", "Только локальные папки"],
  uk: ["Рушій агента", "Профіль Codex", "Профілі Codex не знайдено", "Помилка запиту Codex", "Лише локальні папки"],
  ro: ["Motorul agentului", "Profil Codex", "Nu s-au găsit profiluri Codex", "Cererea Codex a eșuat", "Doar dosare locale"],
};
export const codexLabels = (lang: Lang) => labels[lang];
const accessHelp = {
  en: ["Read-only sandbox. Codex may request approval to run outside it.", "Edits and commands inside the workspace sandbox may run without asking.", "Runs without the sandbox or approval. Use only with trusted projects."],
  ru: ["Песочница только для чтения. Codex может запросить выход из неё.", "Правки и команды внутри песочницы проекта могут выполняться без запроса.", "Без песочницы и запросов. Только для доверенных проектов."],
  uk: ["Пісочниця лише для читання. Codex може запитати дозвіл на вихід із неї.", "Зміни й команди в пісочниці проєкту можуть виконуватись без запиту.", "Без пісочниці та запитів. Лише для довірених проєктів."],
  ro: ["Izolare doar pentru citire. Codex poate cere permisiunea de a ieși din ea.", "Editările și comenzile din proiect pot rula fără confirmare.", "Fără izolare sau confirmare. Doar pentru proiecte de încredere."],
};
export const codexAccessHelp = (lang: Lang) => accessHelp[lang];
const accessNames = {
  en: ["Read only", "Workspace access", "Full access"], ru: ["Только чтение", "Доступ к проекту", "Полный доступ"],
  uk: ["Лише читання", "Доступ до проєкту", "Повний доступ"], ro: ["Doar citire", "Acces la proiect", "Acces complet"],
};
export const codexAccessNames = (lang: Lang) => accessNames[lang];
export const codexPathLabel = (lang: Lang) => ({ en: "Codex CLI path (optional)", ru: "Путь к Codex CLI (необязательно)", uk: "Шлях до Codex CLI (необов’язково)", ro: "Calea Codex CLI (opțional)" })[lang];
export const codexFullTitle = (lang: Lang) => ({ en: "Give Codex full access?", ru: "Дать Codex полный доступ?", uk: "Надати Codex повний доступ?", ro: "Acordați acces complet Codex?" })[lang];

export function useCodex() {
  const [engine, setEngine] = useState<"opencode" | "codex">(() => localStorage.getItem("neovan.engine") === "codex" ? "codex" : "opencode");
  const [profile, setProfile] = useState(() => localStorage.getItem("neovan.codexProfile") ?? "");
  const [cliPath, setCliPath] = useState(() => localStorage.getItem("neovan.codexPath") ?? "");
  const [profiles, setProfiles] = useState<CodexProfile[]>([]);
  const refreshProfiles = useCallback(() => {
    if (!isTauri()) return;
    void invoke<CodexProfile[]>("codex_profiles").then(rows => {
      if (!Array.isArray(rows)) return;
      setProfiles(rows);
      setProfile(old => rows.some(r => r.id === old) ? old : rows[0]?.id ?? "");
    }).catch(() => {});
  }, []);
  useEffect(refreshProfiles, [refreshProfiles]);
  useEffect(() => {
    try { localStorage.setItem("neovan.engine", engine); localStorage.setItem("neovan.codexProfile", profile); localStorage.setItem("neovan.codexPath", cliPath); } catch { /* preferences are optional */ }
  }, [engine, profile, cliPath]);
  return { engine, setEngine, profile, setProfile, profiles, cliPath, setCliPath, refreshProfiles };
}

// Store only thread identifiers. Each profile and folder has a separate conversation.
const threadKey = (sid: string, root: string, profile: string) => "neovan.codexThread." + JSON.stringify([sid, root, profile]);
export function forgetCodexThread(sid: string, except?: string) {
  const prefix = "neovan.codexThread.";
  try {
    for (const key of Object.keys(localStorage)) {
      if (key !== except && key.startsWith(prefix) && JSON.parse(key.slice(prefix.length))[0] === sid) localStorage.removeItem(key);
    }
  } catch { /* storage may be unavailable */ }
}

export async function codexChat(o: {
  sid: string; root: string; profile: string; cliPath: string; prompt: string; freshPrompt: string; fresh: boolean; mode: PermissionMode; images?: string[];
  runs: Map<string, string>; stopped: () => boolean; display: (text: string) => void;
  approve: (action: Approval) => Promise<boolean>; errorLabel: string;
  change: (files: FileChange[]) => void;
}): Promise<Outcome> {
  if (o.stopped()) return "cancelled";
  const key = threadKey(o.sid, o.root, o.profile);
  forgetCodexThread(o.sid, key);
  const runId = crypto.randomUUID();
  let text = "", threadId: string | undefined, failed = false;
  const changes = new Map<string, FileChange>();
  let previous: string | undefined;
  try { previous = o.fresh ? undefined : localStorage.getItem(key) ?? undefined; localStorage.removeItem(key); } catch { /* continue without persistence */ }
  const channel = new Channel<CodexEvent>();
  channel.onmessage = event => {
    if (event.type === "thread") threadId = event.threadId;
    else if (event.type === "delta") { text += event.text; if (!o.stopped()) o.display(text); }
    else if (event.type === "change") {
      const lines = event.diff.split(/\r?\n/).filter(l => /^[ +\-@]/.test(l) && !/^(---|\+\+\+) /.test(l)).slice(0, 300).map(l => l.slice(0, 500));
      changes.set(event.path, { path: event.path, lines, added: lines.filter(l => l[0] === "+").length,
        removed: lines.filter(l => l[0] === "-").length, cut: lines.length >= 300 });
      o.change([...changes.values()]);
    }
    else if (event.type === "done" && event.text && !text) { text = event.text; if (!o.stopped()) o.display(text); }
    else if (event.type === "error") { failed = true; if (!o.stopped()) o.display([text, o.errorLabel + ": " + event.message].filter(Boolean).join("\n\n")); }
    else if (event.type === "approval") {
      const kind = event.kind ?? "run";
      const action: Approval = { kind, label: event.description, text: event.description, native: true };
      void (o.stopped() ? Promise.resolve(false) : o.approve(action)).then(allow =>
        invoke("codex_respond", { id: event.id, allow: allow && !o.stopped() })
      ).catch(() => {});
    }
  };
  o.runs.set(o.sid, runId);
  try {
    await invoke("codex_answer", { request: { runId, profile: o.profile, root: o.root, threadId: previous, prompt: previous ? o.prompt : o.freshPrompt, mode: o.mode, images: o.images, cliPath: o.cliPath.trim() || undefined }, onEvent: channel });
    if (o.stopped()) return "cancelled";
    if (failed) return "localError";
    if (threadId) { try { localStorage.setItem(key, threadId); } catch { /* continue without persistence */ } }
    return text ? "ok" : "emptyReply";
  } catch {
    return o.stopped() ? "cancelled" : "localError";
  } finally { if (o.runs.get(o.sid) === runId) o.runs.delete(o.sid); }
}

export function stopCodex(runs: Map<string, string>, sid: string) {
  const id = runs.get(sid);
  if (id) void invoke("codex_stop", { id }).catch(() => {});
}
