import { Channel, invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { useCallback, useEffect, useRef, useState } from "react";
import type { Approval } from "./agent";
import type { PermissionMode } from "./access";
import type { Outcome } from "./providerStore";
import { isTauri } from "./updates";
import type { Lang } from "./i18n";
import type { FileChange } from "./diff";
import type { ModelPause } from "./keys";

export type CodexProfile = { id: string; name: string };
export type CodexWindow = { usedPercent: number; windowDurationMins?: number | null; resetsAt?: number | null };
export type CodexAccount = { signedIn: boolean; ordinaryUsageAllowed: boolean | null; primary: CodexWindow | null; secondary: CodexWindow | null };
export type CodexLogin = { profile: string; status: "starting" | "pending" | "completed" | "failed" | "cancelled"; verificationUrl?: string; userCode?: string };
type LoginEvent = { profile: string; status: "completed" | "failed" | "cancelled" };
type CodexEvent =
  | { type: "thread"; threadId: string }
  | { type: "delta"; text: string }
  | { type: "change"; path: string; diff: string }
  | { type: "approval"; id: string; description: string; kind?: "run" | "write" | "read" }
  | { type: "done"; text?: string }
  | { type: "limit"; reason: string; resetsAt?: number; partial?: boolean }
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
const profileWords = {
  en: { rotation: "Switch profiles at limits", rotationHelp: "Use another configured profile when Codex reports a limit.", newProfile: "New NeoVan profile", name: "Profile name", create: "Create", signIn: "Sign in", cancel: "Cancel", open: "Open verification page", code: "Device code", waiting: "Waiting for sign-in", complete: "Signed in", failed: "Sign-in failed", cancelled: "Sign-in cancelled", account: "Account status", signedIn: "Signed in", signedOut: "Signed out", primary: "Primary limit", secondary: "Secondary limit", reset: "Resets", createFailed: "Could not create profile", accountFailed: "Could not check account", loginFailed: "Could not start sign-in" },
  ru: { rotation: "Смена профиля при лимите", rotationHelp: "При сообщении Codex о лимите использовать другой настроенный профиль.", newProfile: "Новый профиль NeoVan", name: "Имя профиля", create: "Создать", signIn: "Войти", cancel: "Отмена", open: "Открыть страницу входа", code: "Код устройства", waiting: "Ожидание входа", complete: "Вход выполнен", failed: "Ошибка входа", cancelled: "Вход отменён", account: "Состояние аккаунта", signedIn: "Вход выполнен", signedOut: "Вход не выполнен", primary: "Основной лимит", secondary: "Дополнительный лимит", reset: "Сброс", createFailed: "Не удалось создать профиль", accountFailed: "Не удалось проверить аккаунт", loginFailed: "Не удалось начать вход" },
  uk: { rotation: "Зміна профілю за ліміту", rotationHelp: "За повідомленням Codex про ліміт використати інший налаштований профіль.", newProfile: "Новий профіль NeoVan", name: "Назва профілю", create: "Створити", signIn: "Увійти", cancel: "Скасувати", open: "Відкрити сторінку входу", code: "Код пристрою", waiting: "Очікування входу", complete: "Вхід виконано", failed: "Помилка входу", cancelled: "Вхід скасовано", account: "Стан облікового запису", signedIn: "Вхід виконано", signedOut: "Вхід не виконано", primary: "Основний ліміт", secondary: "Додатковий ліміт", reset: "Скидання", createFailed: "Не вдалося створити профіль", accountFailed: "Не вдалося перевірити обліковий запис", loginFailed: "Не вдалося почати вхід" },
  ro: { rotation: "Schimbă profilul la limită", rotationHelp: "Folosește alt profil configurat când Codex raportează o limită.", newProfile: "Profil NeoVan nou", name: "Numele profilului", create: "Creează", signIn: "Autentificare", cancel: "Anulează", open: "Deschide pagina de verificare", code: "Cod de dispozitiv", waiting: "Se așteaptă autentificarea", complete: "Autentificat", failed: "Autentificare eșuată", cancelled: "Autentificare anulată", account: "Starea contului", signedIn: "Autentificat", signedOut: "Neautentificat", primary: "Limita principală", secondary: "Limita secundară", reset: "Resetare", createFailed: "Profilul nu a putut fi creat", accountFailed: "Contul nu a putut fi verificat", loginFailed: "Autentificarea nu a putut fi pornită" },
};
export const codexProfileWords = (lang: Lang) => profileWords[lang];

export function useCodex() {
  const [engine, setEngine] = useState<"opencode" | "codex">(() => localStorage.getItem("neovan.engine") === "codex" ? "codex" : "opencode");
  const [profile, setProfile] = useState(() => localStorage.getItem("neovan.codexProfile") ?? "");
  const [cliPath, setCliPath] = useState(() => localStorage.getItem("neovan.codexPath") ?? "");
  const [profiles, setProfiles] = useState<CodexProfile[]>([]);
  const [rotation, setRotation] = useState(() => localStorage.getItem("neovan.codexRotation") === "1");
  const [limits, setLimits] = useState<Record<string, number>>(() => {
    try {
      const saved = JSON.parse(localStorage.getItem("neovan.codexLimits") ?? "{}") as Record<string, unknown>;
      return Object.fromEntries(Object.entries(saved).filter(([id, until]) => /^[\w-]+$/.test(id) && typeof until === "number" && Number.isFinite(until) && until > Date.now())) as Record<string, number>;
    } catch { return {}; }
  });
  // Shared by concurrent chats and workers. withCandidates also holds busy routes here.
  const routes = useRef(new Map(Object.entries(limits)));
  const recordLimit = useCallback((id: string, until: number) => {
    if (!/^[\w-]+$/.test(id) || !Number.isFinite(until) || until <= Date.now()) return;
    routes.current.set(id, until);
    setLimits(old => ({ ...old, [id]: Math.max(old[id] ?? 0, until) }));
  }, []);
  const limitsOf = useCallback(() => routes.current, []);
  const [account, setAccount] = useState<CodexAccount>();
  const [accountLoading, setAccountLoading] = useState(false);
  const [loginState, setLoginState] = useState<CodexLogin>();
  const [profileProblem, setProfileProblem] = useState<"create" | "account" | "login" | undefined>();
  const profileNow = useRef(profile);
  profileNow.current = profile;
  const accountRequest = useRef(0);
  const refreshProfiles = useCallback(() => {
    if (!isTauri()) return;
    void invoke<CodexProfile[]>("codex_profiles").then(rows => {
      if (!Array.isArray(rows)) return;
      setProfiles(rows);
      setProfile(old => rows.some(r => r.id === old) ? old : rows[0]?.id ?? "");
    }).catch(() => {});
  }, []);
  useEffect(refreshProfiles, [refreshProfiles]);
  const refreshAccount = useCallback(async (target = profileNow.current) => {
    if (!isTauri() || !target) return undefined;
    const request = ++accountRequest.current;
    setAccountLoading(true);
    setProfileProblem(undefined);
    try {
      const value = await invoke<CodexAccount>("codex_account", { profile: target, cliPath: cliPath.trim() || undefined });
      if (request === accountRequest.current && target === profileNow.current) {
        setAccount(value);
        const blocked = [value.primary, value.secondary].filter((w): w is CodexWindow => !!w && w.usedPercent >= 100 && !!w.resetsAt && w.resetsAt * 1000 > Date.now());
        if (value.ordinaryUsageAllowed === false && blocked.length) recordLimit(target, Math.max(...blocked.map(w => w.resetsAt! * 1000)));
        else if (value.ordinaryUsageAllowed === true) { routes.current.delete(target); setLimits(old => {
          if (!(target in old)) return old;
          const next = { ...old }; delete next[target]; return next;
        }); }
      }
      return value;
    } catch {
      if (request === accountRequest.current && target === profileNow.current) { setAccount(undefined); setProfileProblem("account"); }
      return undefined;
    } finally { if (request === accountRequest.current) setAccountLoading(false); }
  }, [cliPath, recordLimit]);
  useEffect(() => {
    setAccount(undefined);
    if (engine !== "codex" || !profile) return;
    const timer = window.setTimeout(() => { void refreshAccount(profile); }, 600);
    return () => { window.clearTimeout(timer); ++accountRequest.current; };
  }, [engine, profile, refreshAccount]);
  useEffect(() => {
    if (!isTauri()) return;
    let active = true;
    const subscription = listen<LoginEvent>("codex-login", ({ payload }) => {
      if (!active) return;
      setLoginState(old => old?.profile === payload.profile ? { profile: payload.profile, status: payload.status } : old);
      if (payload.status === "completed" && payload.profile === profileNow.current) void refreshAccount(payload.profile);
    });
    return () => { active = false; void subscription.then(unlisten => unlisten()).catch(() => {}); };
  }, [refreshAccount]);
  const createProfile = async (name: string) => {
    const clean = name.trim();
    if (!clean || clean.length > 40 || !isTauri()) return undefined;
    setProfileProblem(undefined);
    try {
      const created = await invoke<CodexProfile>("codex_profile_create", { name: clean });
      setProfiles(old => [...old.filter(p => p.id !== created.id), created]);
      setProfile(created.id);
      return created;
    } catch { setProfileProblem("create"); return undefined; }
  };
  const startLogin = async (target = profileNow.current) => {
    if (!target || !isTauri()) return;
    setProfileProblem(undefined);
    setLoginState({ profile: target, status: "starting" });
    try {
      const info = await invoke<{ verificationUrl: string; userCode: string }>("codex_login_start", { profile: target, cliPath: cliPath.trim() || undefined });
      const url = new URL(info.verificationUrl);
      if (url.protocol !== "https:" || !["auth.openai.com", "openai.com", "chatgpt.com"].includes(url.hostname)) {
        void invoke("codex_login_cancel", { profile: target }).catch(() => {});
        throw Error("Invalid verification address");
      }
      setLoginState(old => old?.profile === target && old.status === "starting" ? { profile: target, status: "pending", ...info } : old);
    } catch {
      setLoginState(old => old?.profile === target && old.status === "starting" ? { profile: target, status: "failed" } : old);
      setProfileProblem("login");
    }
  };
  const cancelLogin = async (target = loginState?.profile) => {
    if (!target) return;
    try { await invoke("codex_login_cancel", { profile: target }); } catch { /* already stopped */ }
    setLoginState({ profile: target, status: "cancelled" });
  };
  useEffect(() => {
    try {
      localStorage.setItem("neovan.engine", engine); localStorage.setItem("neovan.codexProfile", profile); localStorage.setItem("neovan.codexPath", cliPath);
      localStorage.setItem("neovan.codexRotation", rotation ? "1" : "0"); localStorage.setItem("neovan.codexLimits", JSON.stringify(limits));
    } catch { /* preferences are optional */ }
  }, [engine, profile, cliPath, rotation, limits]);
  return { engine, setEngine, profile, setProfile, profiles, cliPath, setCliPath, refreshProfiles,
    rotation, setRotation, limits, limitsOf, recordLimit, account, accountLoading, refreshAccount, createProfile, startLogin, cancelLogin, loginState, profileProblem };
}

// Store only thread identifiers. Each profile and folder has a separate conversation.
const threadKey = (sid: string, root: string, profile: string, scope?: string) => "neovan.codexThread." + JSON.stringify([sid, root, profile, scope ?? ""]);
export function forgetCodexThread(sid: string, except?: string) {
  const prefix = "neovan.codexThread.";
  try {
    for (const key of Object.keys(localStorage)) {
      if (key !== except && key.startsWith(prefix) && JSON.parse(key.slice(prefix.length))[0] === sid) localStorage.removeItem(key);
    }
  } catch { /* storage may be unavailable */ }
}

export async function codexChat(o: {
  sid: string; root: string; profile: string; cliPath: string; prompt: string; freshPrompt: string; fresh: boolean; mode: PermissionMode | "inspect"; images?: string[];
  scope?: string; persist?: boolean;
  runs: Map<string, string>; stopped: () => boolean; display: (text: string) => void;
  approve: (action: Approval) => Promise<boolean>; errorLabel: string;
  change: (files: FileChange[]) => void;
}): Promise<Outcome> {
  if (o.stopped()) return "cancelled";
  const key = threadKey(o.sid, o.root, o.profile, o.scope);
  const persist = o.persist !== false;
  if (persist && !o.scope) forgetCodexThread(o.sid, key);
  const runKey = o.scope ? JSON.stringify([o.sid, o.scope]) : o.sid;
  const runId = crypto.randomUUID();
  let text = "", threadId: string | undefined, failed = false;
  let limit: ModelPause | undefined;
  const changes = new Map<string, FileChange>();
  let previous: string | undefined;
  try { if (persist) { previous = o.fresh ? undefined : localStorage.getItem(key) ?? undefined; localStorage.removeItem(key); } } catch { /* continue without persistence */ }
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
    else if (event.type === "limit") {
      // Spending and session budgets require an explicit user decision.
      if (!["rateLimitExceeded", "usageLimitExceeded"].includes(event.reason)) {
        failed = true;
        if (!o.stopped()) o.display([text, o.errorLabel + ": " + event.reason].filter(Boolean).join("\n\n"));
        return;
      }
      const reset = typeof event.resetsAt === "number" ? event.resetsAt * 1000 : 0;
      const known = Number.isFinite(reset) && reset > Date.now();
      limit = { name: o.profile, until: known ? reset : Date.now() + 15 * 60_000, estimated: !known,
        partial: event.partial !== false || !!text || changes.size > 0 };
    }
    else if (event.type === "error") { failed = true; if (!limit && !o.stopped()) o.display([text, o.errorLabel + ": " + event.message].filter(Boolean).join("\n\n")); }
    else if (event.type === "approval") {
      const kind = event.kind ?? "run";
      const action: Approval = { kind, label: event.description, text: event.description, native: true };
      void (o.stopped() || o.mode === "inspect" ? Promise.resolve(false) : o.approve(action)).then(allow =>
        invoke("codex_respond", { id: event.id, allow: allow && !o.stopped() })
      ).catch(() => {});
    }
  };
  o.runs.set(runKey, runId);
  try {
    await invoke("codex_answer", { request: { runId, profile: o.profile, root: o.root, threadId: previous, prompt: previous ? o.prompt : o.freshPrompt, mode: o.mode, images: o.images, cliPath: o.cliPath.trim() || undefined }, onEvent: channel });
    if (o.stopped()) return "cancelled";
    if (limit) return limit;
    if (failed) return "localError";
    if (persist && threadId) { try { localStorage.setItem(key, threadId); } catch { /* continue without persistence */ } }
    return text ? "ok" : "emptyReply";
  } catch {
    return o.stopped() ? "cancelled" : limit ?? "localError";
  } finally { if (o.runs.get(runKey) === runId) o.runs.delete(runKey); }
}

export function stopCodex(runs: Map<string, string>, sid: string) {
  const prefix = JSON.stringify([sid]).slice(0, -1) + ",";
  for (const [key, id] of runs) if (key === sid || key.startsWith(prefix)) void invoke("codex_stop", { id }).catch(() => {});
}
