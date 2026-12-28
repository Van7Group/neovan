import { Channel, invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { Approval } from "./agent";
import type { PermissionMode } from "./access";
import type { Outcome } from "./providerStore";
import { isTauri } from "./updates";
import type { Lang } from "./i18n";
import { relative, type FileChange } from "./diff";
import { joinChanges, shownEdit, type CodexEdit } from "./codexEdits";
import { signedIn } from "./codexTeam";
import { findAccount } from "./codexConnect";
import { profileTitles, savedEmails } from "./codexAccounts";
import { pickModel, readModels, savedModels, type CodexModel } from "./codexModels";
import type { Step, StepKind } from "./localOpenCode";
import type { ModelPause } from "./keys";

export type CodexProfile = { id: string; name: string };
export type CodexWindow = { usedPercent: number; windowDurationMins?: number | null; resetsAt?: number | null };
export type CodexAccount = { signedIn: boolean; ordinaryUsageAllowed: boolean | null; primary: CodexWindow | null; secondary: CodexWindow | null; email?: string | null; plan?: string | null; models?: unknown };
export type CodexLogin = { profile: string; status: "starting" | "pending" | "completed" | "failed" | "cancelled"; verificationUrl?: string; userCode?: string };
type LoginEvent = { profile: string; status: "completed" | "failed" | "cancelled" };
type CodexEvent =
  | { type: "thread"; threadId: string }
  // The project is read only although edits were chosen.
  | { type: "access" }
  | { type: "delta"; id: string; text: string }
  | { type: "step"; id: string; kind?: StepKind; text?: string }
  | { type: "change"; change: CodexEdit }
  | { type: "approval"; id: string; description: string; kind: "run" | "write"; changes?: CodexEdit[] | null }
  | { type: "done"; status?: string }
  | { type: "limit"; reason: string; resetsAt?: number | null; partial: boolean }
  | { type: "error"; code: string }
  | { type: "end" };

const labels = {
  en: ["Agent engine", "Codex profile", "No Codex profiles found", "Codex request failed", "Local folders only"],
  ru: ["Движок агента", "Профиль Codex", "Профили Codex не найдены", "Ошибка запроса Codex", "Только локальные папки"],
  uk: ["Рушій агента", "Профіль Codex", "Профілі Codex не знайдено", "Помилка запиту Codex", "Лише локальні папки"],
  ro: ["Motorul agentului", "Profil Codex", "Nu s-au găsit profiluri Codex", "Cererea Codex a eșuat", "Doar dosare locale"],
};
export const codexLabels = (lang: Lang) => labels[lang];
const accessHelp = {
  en: ["Edits and commands ask first. Codex reads files without asking, also those with keys and passwords.", "Edits and commands inside the project may run without asking. Codex reads all files without asking, also those with keys and passwords.", "Runs without the sandbox or approval. Use only with trusted projects."],
  ru: ["Правки и команды спрашивают разрешение. Файлы Codex читает без вопроса, в том числе с ключами и паролями.", "Правки и команды внутри проекта могут выполняться без вопроса. Файлы Codex читает без вопроса, в том числе с ключами и паролями.", "Без песочницы и запросов. Только для доверенных проектов."],
  uk: ["Зміни й команди питають дозвіл. Файли Codex читає без запиту, зокрема з ключами й паролями.", "Зміни й команди всередині проєкту можуть виконуватись без запиту. Файли Codex читає без запиту, зокрема з ключами й паролями.", "Без пісочниці та запитів. Лише для довірених проєктів."],
  ro: ["Editările și comenzile cer permisiunea. Codex citește fișierele fără să întrebe, inclusiv cele cu chei și parole.", "Editările și comenzile din proiect pot rula fără confirmare. Codex citește fișierele fără să întrebe, inclusiv cele cu chei și parole.", "Fără izolare sau confirmare. Doar pentru proiecte de încredere."],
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
  en: { rotation: "Switch profiles at limits", rotationHelp: "At a limit another signed-in profile answers. Agents of Orchestrator are spread over all signed-in profiles from the start.", newProfile: "New NeoVan profile", name: "Profile name", create: "Create", signIn: "Sign in", cancel: "Cancel", open: "Open verification page", code: "Device code", waiting: "Waiting for sign-in", complete: "Signed in", failed: "Sign-in failed", cancelled: "Sign-in cancelled", account: "Account status", signedIn: "Signed in", signedOut: "Signed out", primary: "Primary limit", secondary: "Secondary limit", reset: "Resets", createFailed: "Could not create profile", accountFailed: "Could not check account", loginFailed: "Could not start sign-in" },
  ru: { rotation: "Смена профиля при лимите", rotationHelp: "При лимите отвечает другой профиль, в котором выполнен вход. Агенты Orchestrator сразу распределяются по всем таким профилям.", newProfile: "Новый профиль NeoVan", name: "Имя профиля", create: "Создать", signIn: "Войти", cancel: "Отмена", open: "Открыть страницу входа", code: "Код устройства", waiting: "Ожидание входа", complete: "Вход выполнен", failed: "Ошибка входа", cancelled: "Вход отменён", account: "Состояние аккаунта", signedIn: "Вход выполнен", signedOut: "Вход не выполнен", primary: "Основной лимит", secondary: "Дополнительный лимит", reset: "Сброс", createFailed: "Не удалось создать профиль", accountFailed: "Не удалось проверить аккаунт", loginFailed: "Не удалось начать вход" },
  uk: { rotation: "Зміна профілю за ліміту", rotationHelp: "За ліміту відповідає інший профіль, у якому виконано вхід. Агенти Orchestrator одразу розподіляються між усіма такими профілями.", newProfile: "Новий профіль NeoVan", name: "Назва профілю", create: "Створити", signIn: "Увійти", cancel: "Скасувати", open: "Відкрити сторінку входу", code: "Код пристрою", waiting: "Очікування входу", complete: "Вхід виконано", failed: "Помилка входу", cancelled: "Вхід скасовано", account: "Стан облікового запису", signedIn: "Вхід виконано", signedOut: "Вхід не виконано", primary: "Основний ліміт", secondary: "Додатковий ліміт", reset: "Скидання", createFailed: "Не вдалося створити профіль", accountFailed: "Не вдалося перевірити обліковий запис", loginFailed: "Не вдалося почати вхід" },
  ro: { rotation: "Schimbă profilul la limită", rotationHelp: "La limită răspunde alt profil autentificat. Agenții Orchestrator sunt împărțiți de la început între toate aceste profiluri.", newProfile: "Profil NeoVan nou", name: "Numele profilului", create: "Creează", signIn: "Autentificare", cancel: "Anulează", open: "Deschide pagina de verificare", code: "Cod de dispozitiv", waiting: "Se așteaptă autentificarea", complete: "Autentificat", failed: "Autentificare eșuată", cancelled: "Autentificare anulată", account: "Starea contului", signedIn: "Autentificat", signedOut: "Neautentificat", primary: "Limita principală", secondary: "Limita secundară", reset: "Resetare", createFailed: "Profilul nu a putut fi creat", accountFailed: "Contul nu a putut fi verificat", loginFailed: "Autentificarea nu a putut fi pornită" },
};
export const codexProfileWords = (lang: Lang) => profileWords[lang];

// Every code that codex.rs sends, and the notes of this file.
const problems = {
  en: {
    start: "The request to Codex could not be started. Try again.",
    profile: "This Codex profile was not found. Choose another one in Settings.",
    folder: "The project folder was not found.",
    images: "Codex takes up to 8 photos, 20 MB in all, as PNG, JPEG or WebP.",
    cli: "The Codex program was not found. Install Codex or give the path to codex.exe in Settings.",
    closed: "Codex closed before the reply was finished. Check the project files before trying again.",
    inspect: "This version of Codex cannot be limited to reading. Update Codex.",
    thread: "Codex could not start a conversation. Check the settings of this profile.",
    timeout: "Codex did not answer in time. Try again.",
    signIn: "This Codex profile is not signed in. Sign in on the settings page. A profile made outside NeoVan is signed in from Codex itself.",
    context: "The conversation is too long for the model. Start a new chat.",
    busy: "The Codex server is overloaded. Try again in a few minutes.",
    network: "The connection to the Codex server was lost. Check the internet and try again.",
    model: "This Codex model is not available to the account. Choose another one.",
    policy: "Codex refused this request because of its rules.",
    sandbox: "The Codex sandbox failed, so commands and edits do not work. Check the Codex settings.",
    turn: "Codex could not finish the reply. Check the project files before trying again.",
    spend: "The spending limit of this Codex account is used up. Raise it in the account or choose another profile.",
    access: "The Codex sandbox is not ready on this computer, so the project is read only and every edit asks first.",
    limit: "{name} has reached its Codex limit in the middle of the work. What is done stays in the files. The limit resets {time}, then write “continue”.",
    photo: "Codex takes photos as PNG, JPEG or WebP. Save this one in another format.",
  },
  ru: {
    start: "Не удалось начать запрос к Codex. Попробуйте ещё раз.",
    profile: "Этот профиль Codex не найден. Выберите другой в настройках.",
    folder: "Папка проекта не найдена.",
    images: "Codex принимает до 8 фото, всего до 20 МБ, в формате PNG, JPEG или WebP.",
    cli: "Программа Codex не найдена. Установите Codex или укажите путь к codex.exe в настройках.",
    closed: "Codex закрылся, не закончив ответ. Проверьте файлы проекта, прежде чем повторять.",
    inspect: "Эту версию Codex нельзя ограничить чтением. Обновите Codex.",
    thread: "Codex не смог начать разговор. Проверьте настройки этого профиля.",
    timeout: "Codex не ответил вовремя. Попробуйте ещё раз.",
    signIn: "В этом профиле Codex не выполнен вход. Войдите на странице настроек. В профиль, созданный не в NeoVan, входят в самом Codex.",
    context: "Разговор слишком длинный для модели. Начните новый чат.",
    busy: "Сервер Codex перегружен. Попробуйте через несколько минут.",
    network: "Связь с сервером Codex прервалась. Проверьте интернет и попробуйте ещё раз.",
    model: "Эта модель Codex недоступна аккаунту. Выберите другую.",
    policy: "Codex отказался выполнять этот запрос по своим правилам.",
    sandbox: "Песочница Codex не сработала, поэтому команды и правки не работают. Проверьте настройки Codex.",
    turn: "Codex не смог закончить ответ. Проверьте файлы проекта, прежде чем повторять.",
    spend: "Лимит расходов этого аккаунта Codex исчерпан. Увеличьте его в аккаунте или выберите другой профиль.",
    access: "Песочница Codex на этом компьютере не готова, поэтому проект открыт только для чтения и о каждой правке будет вопрос.",
    limit: "{name}: лимит Codex закончился посреди работы. Сделанное осталось в файлах. Лимит сбросится {time}, после этого напишите «продолжи».",
    photo: "Codex принимает фото в формате PNG, JPEG или WebP. Сохраните это фото в другом формате.",
  },
  uk: {
    start: "Не вдалося почати запит до Codex. Спробуйте ще раз.",
    profile: "Цей профіль Codex не знайдено. Виберіть інший у налаштуваннях.",
    folder: "Теку проєкту не знайдено.",
    images: "Codex приймає до 8 фото, разом до 20 МБ, у форматі PNG, JPEG або WebP.",
    cli: "Програму Codex не знайдено. Установіть Codex або вкажіть шлях до codex.exe в налаштуваннях.",
    closed: "Codex закрився, не закінчивши відповідь. Перевірте файли проєкту, перш ніж повторювати.",
    inspect: "Цю версію Codex не можна обмежити читанням. Оновіть Codex.",
    thread: "Codex не зміг почати розмову. Перевірте налаштування цього профілю.",
    timeout: "Codex не відповів вчасно. Спробуйте ще раз.",
    signIn: "У цьому профілі Codex не виконано вхід. Увійдіть на сторінці налаштувань. У профіль, створений не в NeoVan, входять у самому Codex.",
    context: "Розмова задовга для моделі. Почніть новий чат.",
    busy: "Сервер Codex перевантажений. Спробуйте за кілька хвилин.",
    network: "Зв’язок із сервером Codex перервався. Перевірте інтернет і спробуйте ще раз.",
    model: "Ця модель Codex недоступна обліковому запису. Виберіть іншу.",
    policy: "Codex відмовився виконувати цей запит за своїми правилами.",
    sandbox: "Пісочниця Codex не спрацювала, тому команди й зміни не працюють. Перевірте налаштування Codex.",
    turn: "Codex не зміг закінчити відповідь. Перевірте файли проєкту, перш ніж повторювати.",
    spend: "Ліміт витрат цього облікового запису Codex вичерпано. Збільште його в обліковому записі або виберіть інший профіль.",
    access: "Пісочниця Codex на цьому комп’ютері не готова, тому проєкт відкрито лише для читання і про кожну зміну буде запит.",
    limit: "{name}: ліміт Codex закінчився посеред роботи. Зроблене залишилося у файлах. Ліміт скинеться {time}, після цього напишіть «продовжуй».",
    photo: "Codex приймає фото у форматі PNG, JPEG або WebP. Збережіть це фото в іншому форматі.",
  },
  ro: {
    start: "Cererea către Codex nu a putut fi pornită. Încearcă din nou.",
    profile: "Acest profil Codex nu a fost găsit. Alege altul în setări.",
    folder: "Dosarul proiectului nu a fost găsit.",
    images: "Codex acceptă până la 8 fotografii, 20 MB în total, în format PNG, JPEG sau WebP.",
    cli: "Programul Codex nu a fost găsit. Instalează Codex sau indică în setări calea către codex.exe.",
    closed: "Codex s-a închis înainte de a termina răspunsul. Verifică fișierele proiectului înainte de a repeta.",
    inspect: "Această versiune Codex nu poate fi limitată la citire. Actualizează Codex.",
    thread: "Codex nu a putut începe conversația. Verifică setările acestui profil.",
    timeout: "Codex nu a răspuns la timp. Încearcă din nou.",
    signIn: "Acest profil Codex nu este autentificat. Autentifică-te în pagina de setări. Într-un profil creat în afara NeoVan te autentifici din Codex.",
    context: "Conversația este prea lungă pentru model. Începe un chat nou.",
    busy: "Serverul Codex este supraîncărcat. Încearcă peste câteva minute.",
    network: "Conexiunea cu serverul Codex s-a întrerupt. Verifică internetul și încearcă din nou.",
    model: "Acest model Codex nu este disponibil pentru cont. Alege altul.",
    policy: "Codex a refuzat această cerere din cauza regulilor sale.",
    sandbox: "Izolarea Codex nu a funcționat, așa că editările și comenzile nu merg. Verifică setările Codex.",
    turn: "Codex nu a putut termina răspunsul. Verifică fișierele proiectului înainte de a repeta.",
    spend: "Limita de cheltuieli a acestui cont Codex s-a epuizat. Mărește-o în cont sau alege alt profil.",
    access: "Izolarea Codex nu este pregătită pe acest computer, așa că proiectul este doar pentru citire și fiecare editare cere permisiunea.",
    limit: "{name}: limita Codex s-a epuizat în mijlocul lucrului. Ce s-a făcut a rămas în fișiere. Limita se resetează {time}, apoi scrie „continuă”.",
    photo: "Codex acceptă fotografii PNG, JPEG sau WebP. Salvează fotografia în alt format.",
  },
};
export type CodexProblem = keyof typeof problems.en;
export const codexProblem = (lang: Lang, code: string) => problems[lang][code in problems.en ? code as CodexProblem : "turn"];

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
  const [accounts, setAccounts] = useState<Record<string, CodexAccount>>({});
  const [emails, setEmails] = useState(() => savedEmails(localStorage.getItem("neovan.codexEmails")));
  // Kept on this computer, so the models are in the menu before the first check is over.
  const [catalog, setCatalog] = useState(() => savedModels(localStorage.getItem("neovan.codexModels")));
  const [modelId, setModelId] = useState(() => localStorage.getItem("neovan.codexModel") ?? "");
  const [effort, setEffort] = useState(() => localStorage.getItem("neovan.codexEffort") ?? "");
  const models: CodexModel[] = catalog[profile] ?? [];
  const model = pickModel(models, modelId);
  const titles = useMemo(() => profileTitles(profiles, emails), [profiles, emails]);
  const [accountLoading, setAccountLoading] = useState(false);
  const [loginState, setLoginState] = useState<CodexLogin>();
  const [profileProblem, setProfileProblem] = useState<"create" | "account" | "login" | "cli" | undefined>();
  // The sign-in that was started to answer with Codex, not only to add an account.
  const wanted = useRef("");
  const profileNow = useRef(profile);
  profileNow.current = profile;
  const accountRequest = useRef(0);
  const path = useRef(cliPath);
  path.current = cliPath;
  const [ready] = useState(() => signedIn(id =>
    invoke<CodexAccount>("codex_account", { profile: id, cliPath: path.current.trim() || undefined }).then(a => a.signedIn)));
  // A window that was loaded again shows no turn of Codex, so none may go on unseen.
  useEffect(() => { if (isTauri()) void invoke("codex_reset").catch(() => {}); }, []);
  const refreshProfiles = useCallback(() => {
    if (!isTauri()) return;
    void invoke<CodexProfile[]>("codex_profiles").then(rows => {
      if (!Array.isArray(rows)) return;
      setProfiles(rows);
      setProfile(old => rows.some(r => r.id === old) ? old : rows[0]?.id ?? "");
    }).catch(() => {});
  }, []);
  useEffect(refreshProfiles, [refreshProfiles]);
  const take = useCallback((id: string, value: CodexAccount) => {
    setAccounts(old => ({ ...old, [id]: value }));
    const list = readModels(value.models);
    if (list.length || !value.signedIn) setCatalog(old => {
      const next = { ...old };
      if (value.signedIn) next[id] = list; else delete next[id];
      return next;
    });
    setEmails(old => {
      const next = { ...old };
      if (value.email) next[id] = value.email; else delete next[id];
      return next;
    });
    const blocked = [value.primary, value.secondary].filter((w): w is CodexWindow => !!w && w.usedPercent >= 100 && !!w.resetsAt && w.resetsAt * 1000 > Date.now());
    if (value.ordinaryUsageAllowed === false && blocked.length) recordLimit(id, Math.max(...blocked.map(w => w.resetsAt! * 1000)));
    else if (value.ordinaryUsageAllowed === true) { routes.current.delete(id); setLimits(old => {
      if (!(id in old)) return old;
      const next = { ...old }; delete next[id]; return next;
    }); }
  }, [recordLimit]);
  const [checking, setChecking] = useState(false);
  const checkingNow = useRef(false), checkedAt = useRef(0);
  // Each check starts the program, so they go one after another and not again within a minute.
  const refreshAccounts = useCallback(async (again = false) => {
    if (!isTauri() || checkingNow.current || (!again && Date.now() - checkedAt.current < 60_000)) return;
    checkingNow.current = true;
    setChecking(true);
    try {
      const rows = await invoke<CodexProfile[]>("codex_profiles");
      setProfiles(rows);
      for (const { id } of rows) {
        try {
          const value = await invoke<CodexAccount>("codex_account", { profile: id, cliPath: path.current.trim() || undefined });
          take(id, value);
          if (id === profileNow.current) setAccount(value);
        } catch (error) {
          setAccounts(old => { const next = { ...old }; delete next[id]; return next; });
          // Without the program itself no profile can be checked.
          if (String(error) === "cli") break;
        }
      }
      checkedAt.current = Date.now();
    } catch { /* the list stays as it was */ }
    finally { checkingNow.current = false; setChecking(false); }
  }, [take]);
  const refreshAccount = useCallback(async (target = profileNow.current) => {
    if (!isTauri() || !target) return undefined;
    const request = ++accountRequest.current;
    setAccountLoading(true);
    setProfileProblem(undefined);
    try {
      const value = await invoke<CodexAccount>("codex_account", { profile: target, cliPath: cliPath.trim() || undefined, stay: true });
      if (request === accountRequest.current && target === profileNow.current) {
        setAccount(value);
        take(target, value);
      }
      return value;
    } catch (error) {
      if (request === accountRequest.current && target === profileNow.current) { setAccount(undefined); setProfileProblem(String(error) === "cli" ? "cli" : "account"); }
      return undefined;
    } finally { if (request === accountRequest.current) setAccountLoading(false); }
  }, [cliPath, take]);
  useEffect(() => {
    setAccount(undefined);
    if (engine !== "codex" || !profile) return;
    const timer = window.setTimeout(() => { void refreshAccount(profile); }, 600);
    // The answer that is still on its way is not waited for any more.
    return () => { window.clearTimeout(timer); ++accountRequest.current; setAccountLoading(false); };
  }, [engine, profile, refreshAccount]);
  useEffect(() => {
    if (!isTauri()) return;
    let active = true;
    const subscription = listen<LoginEvent>("codex-login", ({ payload }) => {
      if (!active) return;
      setLoginState(old => old?.profile === payload.profile ? { profile: payload.profile, status: payload.status } : old);
      ready.forget(payload.profile);
      const chosen = wanted.current === payload.profile;
      if (chosen) wanted.current = "";
      if (payload.status === "completed") {
        if (chosen) { setProfile(payload.profile); setEngine("codex"); }
        if (chosen || payload.profile === profileNow.current) void refreshAccount(payload.profile);
        else void refreshAccounts(true);
      }
    });
    return () => { active = false; void subscription.then(unlisten => unlisten()).catch(() => {}); };
  }, [refreshAccount, refreshAccounts, ready]);
  // A turn found out that the sign-in is gone.
  const signedOut = useCallback((id: string) => {
    ready.forget(id);
    if (id === profileNow.current) setAccount(old => old && { ...old, signedIn: false });
  }, [ready]);
  const createProfile = async (name: string) => {
    const clean = name.trim();
    if (!clean || clean.length > 40 || !isTauri()) return undefined;
    setProfileProblem(undefined);
    try {
      const created = await invoke<CodexProfile>("codex_profile_create", { name: clean });
      setProfiles(old => [...old.filter(p => p.id !== created.id), created]);
      return created;
    } catch { setProfileProblem("create"); return undefined; }
  };
  const cancelled = useRef(new Set<string>());
  const startLogin = async (target = profileNow.current) => {
    if (!target || !isTauri()) return;
    setProfileProblem(undefined);
    cancelled.current.delete(target);
    setLoginState({ profile: target, status: "starting" });
    try {
      const info = await invoke<{ verificationUrl: string; userCode: string }>("codex_login_start", { profile: target, cliPath: cliPath.trim() || undefined });
      const url = new URL(info.verificationUrl);
      if (url.protocol !== "https:" || !["auth.openai.com", "openai.com", "chatgpt.com"].includes(url.hostname)) {
        void invoke("codex_login_cancel", { profile: target }).catch(() => {});
        throw Error("Invalid verification address");
      }
      setLoginState(old => old?.profile === target && old.status === "starting" ? { profile: target, status: "pending", ...info } : old);
    } catch (error) {
      // The Cancel button ends the wait the same way.
      if (cancelled.current.has(target)) return;
      setLoginState(old => old?.profile === target && old.status === "starting" ? { profile: target, status: "failed" } : old);
      setProfileProblem(String(error) === "cli" ? "cli" : "login");
    }
  };
  // Starts the program before the first message, so the answer does not wait for it.
  const warm = useCallback((root: string, mode: string) => {
    if (isTauri() && profile) void invoke("codex_warm", { profile, root, mode, cliPath: cliPath.trim() || undefined }).catch(() => {});
  }, [profile, cliPath]);
  const [connecting, setConnecting] = useState(false);
  const connect = async (another = false) => {
    if (connecting || !isTauri()) return;
    setConnecting(true);
    setProfileProblem(undefined);
    setLoginState(undefined);
    // What the search learned is shown at once: another check would start the program again.
    const seen = new Map<string, CodexAccount>();
    try {
      const found = await findAccount({
        profiles: () => invoke<CodexProfile[]>("codex_profiles"),
        account: async id => {
          const value = await invoke<CodexAccount>("codex_account", { profile: id, cliPath: cliPath.trim() || undefined, stay: !another });
          seen.set(id, value);
          return value;
        },
        create: createProfile,
      }, profileNow.current, another);
      if (!found) return;
      if (found.signIn) { wanted.current = another ? "" : found.id; await startLogin(found.id); return; }
      const value = seen.get(found.id);
      if (value) take(found.id, value);
      // The same profile again: nothing else would notice that it is signed in now.
      if (value && found.id === profileNow.current) setAccount(value);
      setProfile(found.id);
      setEngine("codex");
    } catch (error) { setProfileProblem(String(error) === "cli" ? "cli" : "account"); }
    finally { setConnecting(false); }
  };
  const cancelLogin = async (target = loginState?.profile) => {
    if (!target) return;
    cancelled.current.add(target);
    try { await invoke("codex_login_cancel", { profile: target }); } catch { /* already stopped */ }
    // A new sign-in may have started in the meantime.
    if (!cancelled.current.has(target)) return;
    setLoginState(old => old?.profile === target && old.status !== "completed" ? { profile: target, status: "cancelled" } : old);
  };
  useEffect(() => {
    try {
      localStorage.setItem("neovan.engine", engine); localStorage.setItem("neovan.codexProfile", profile); localStorage.setItem("neovan.codexPath", cliPath);
      localStorage.setItem("neovan.codexRotation", rotation ? "1" : "0"); localStorage.setItem("neovan.codexLimits", JSON.stringify(limits));
      localStorage.setItem("neovan.codexEmails", JSON.stringify(emails)); localStorage.setItem("neovan.codexModels", JSON.stringify(catalog));
      localStorage.setItem("neovan.codexModel", modelId); localStorage.setItem("neovan.codexEffort", effort);
    } catch { /* preferences are optional */ }
  }, [engine, profile, cliPath, rotation, limits, emails, catalog, modelId, effort]);
  return { engine, setEngine, warm, models, model, setModelId, effort, setEffort, modelsOf: (id: string) => catalog[id] ?? [], profile, setProfile, profiles, cliPath, setCliPath, refreshProfiles,
    rotation, setRotation, limits, limitsOf, recordLimit, ready, signedOut, account, accounts, titles, checking, refreshAccounts, accountLoading, refreshAccount, createProfile, connect, connecting, startLogin, cancelLogin, loginState, profileProblem };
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

// The kinds of limits that pass by themselves. The others need a decision of the user.
const PASSING = ["rateLimitExceeded", "usageLimitExceeded"];

export async function codexChat(o: {
  sid: string; root: string; profile: string; name?: string; cliPath: string; prompt: string; freshPrompt: string; fresh: boolean; mode: PermissionMode | "inspect"; images?: string[];
  model?: string; effort?: string;
  scope?: string; persist?: boolean;
  runs: Map<string, string>; stopped: () => boolean; display: (text: string) => void;
  approve: (action: Approval) => Promise<boolean>;
  // A code of codexProblem: why there is no whole reply, or a note about the access.
  problem?: (code: string) => void;
  step?: (now?: Step) => void;
  change?: (files: FileChange[]) => void;
  // All edits of this turn, once it is over.
  made?: (edits: CodexEdit[]) => Promise<void>;
}): Promise<Outcome> {
  if (o.stopped()) return "cancelled";
  const key = threadKey(o.sid, o.root, o.profile, o.scope);
  const persist = o.persist !== false;
  if (persist && !o.scope) forgetCodexThread(o.sid, key);
  const runKey = o.scope ? JSON.stringify([o.sid, o.scope]) : o.sid;
  const runId = crypto.randomUUID();
  let threadId: string | undefined, failed: string | undefined, step: string | undefined;
  let limit: ModelPause | undefined;
  let worked = false;
  let changes: FileChange[] = [];
  const edits: CodexEdit[] = [];
  // Codex writes several messages in one reply.
  const messages = new Map<string, string>();
  const text = () => [...messages.values()].filter(Boolean).join("\n\n");
  let previous: string | undefined;
  try { if (persist) { previous = o.fresh ? undefined : localStorage.getItem(key) ?? undefined; localStorage.removeItem(key); } } catch { /* continue without persistence */ }
  let ended = () => {};
  const end = new Promise<void>(resolve => { ended = resolve; });
  // The turn is over for the chat. What still comes may not change the reply any more.
  let closed = false;
  const channel = new Channel<CodexEvent>();
  channel.onmessage = event => {
    if (closed) return;
    if (event.type === "end") ended();
    else if (event.type === "thread") threadId = event.threadId;
    else if (event.type === "access") o.problem?.("access");
    else if (event.type === "delta") {
      messages.set(event.id, (messages.get(event.id) ?? "") + event.text);
      if (!o.stopped()) o.display(text());
    }
    else if (event.type === "step") {
      worked = true;
      if (event.kind) {
        step = event.id;
        const text = event.kind === "edit" ? (event.text ?? "").split(", ").map(path => relative(o.root, path)).join(", ") : event.text ?? "";
        if (!o.stopped()) o.step?.({ kind: event.kind, text, id: event.id });
      } else if (step === event.id) { step = undefined; o.step?.(undefined); }
    }
    else if (event.type === "change") {
      edits.push(event.change);
      changes = joinChanges(changes, [shownEdit(o.root, event.change)]);
      o.change?.(changes);
    }
    else if (event.type === "limit") {
      if (!PASSING.includes(event.reason)) { failed = "spend"; return; }
      const reset = typeof event.resetsAt === "number" ? event.resetsAt * 1000 : 0;
      const known = Number.isFinite(reset) && reset > Date.now();
      // A turn that only reads is safe to repeat, whatever it has written.
      limit = { name: o.name ?? o.profile, until: known ? reset : Date.now() + 15 * 60_000, estimated: !known, partial: event.partial && o.mode !== "inspect" };
    }
    else if (event.type === "error") failed = event.code;
    else if (event.type === "approval") {
      const shown = (event.changes ?? []).map(edit => shownEdit(o.root, edit));
      const action: Approval = { kind: event.kind, label: shown.map(c => c.path).join(", ") || event.description,
        text: event.description, native: true, ...(shown.length && { changes: joinChanges([], shown) }) };
      void (o.stopped() || o.mode === "inspect" ? Promise.resolve(false) : o.approve(action)).then(allow =>
        invoke("codex_respond", { id: event.id, allow: allow && !closed && !o.stopped() })
      ).catch(() => {});
    }
  };
  o.runs.set(runKey, runId);
  try {
    await invoke("codex_answer", { request: { runId, profile: o.profile, root: o.root, threadId: previous, prompt: previous ? o.prompt : o.freshPrompt, freshPrompt: o.freshPrompt, mode: o.mode, model: o.model, effort: o.effort, images: o.images, cliPath: o.cliPath.trim() || undefined }, onEvent: channel })
      .catch(() => { failed ??= limit ? undefined : "turn"; });
    // Large events can come after the answer of the command itself.
    await Promise.race([end, new Promise(resolve => setTimeout(resolve, 5000))]);
    closed = true;
    if (step) o.step?.(undefined);
    if (edits.length) await o.made?.(edits);
    if (o.stopped()) return "cancelled";
    if (limit) return limit;
    if (failed) {
      o.problem?.(failed);
      // Nothing was done yet, so another profile may answer.
      return failed === "signIn" && !worked && !messages.size ? "unavailable" : "localError";
    }
    if (persist && threadId) { try { localStorage.setItem(key, threadId); } catch { /* continue without persistence */ } }
    return text() ? "ok" : "emptyReply";
  } finally { closed = true; if (o.runs.get(runKey) === runId) o.runs.delete(runKey); }
}

export function stopCodex(runs: Map<string, string>, sid: string) {
  const prefix = JSON.stringify([sid]).slice(0, -1) + ",";
  for (const [key, id] of runs) if (key === sid || key.startsWith(prefix)) void invoke("codex_stop", { id }).catch(() => {});
}
