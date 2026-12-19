import { createContext, useContext, useEffect, useState, type ReactNode } from "react";

// UI language: English by default (open-source), Russian available.
// The choice is stored on-device only (localStorage), like the theme.
export type Lang = "en" | "ru";
export const LANG_KEY = "neovan-lang";

export function loadLang(): Lang {
  return localStorage.getItem(LANG_KEY) === "ru" ? "ru" : "en";
}

const en = {
  newSession: "New session",
  searchSessions: "Search sessions",
  settings: "Settings",
  recent: "Recent",
  closeSearch: "Close search",
  menu: "Menu",
  sidebar: "Sidebar",
  minimize: "Minimize",
  maximize: "Maximize",
  close: "Close",
  closePanel: "Close panel",
  panel: "Panel",
  more: "More",
  changeProjectIcon: "Change project icon",
  projectIcon: "Project icon",
  projectColor: "Project color",
  rename: "Rename",
  renameSession: "Session title",
  clearMessages: "Clear messages",
  deleteSession: "Delete session",
  contextTitle: "Estimated session context size (tokens)",
  sessionChanges: "Session changes",
  noFileChanges: "No files have changed yet.",
  changesAppearHere: "Project changes will appear here.",
  askSomething: "Ask something…",
  attachFiles: "Attach files",
  send: "Send",
  removeFilePrefix: "Remove",
  attachedFiles: "Attached files",
  attachedFilesList: "Attached files: {names}",
  emptySession: "New session. Write a message below.",
  working: "Working… {seconds}s",
  copied: "Copied",
  copy: "Copy",
  changed: "Changed",
  filesWord: "files",
  updateAvailable: "A new version of NeoVan is available — {version}",
  openRelease: "Open release",
  addKeyFirst:
    "Add an OpenCode key in Settings → Providers — and the chat will start replying for real.",
  emptyResponse: "— empty response from the model.",
  providerHttpError:
    "The provider returned HTTP {status}. Check the model and keys in settings.",
  keysUnavailable:
    "Could not complete the request: saved keys are currently unavailable. Check them in Settings → Providers — there is a “Test” button there.",
  systemPrompt:
    "Working mode: agent {agent}, model variant {variant}. Reply in the user's language.",
  sessionFallback: "Session",
  palette: "Command menu",
  palettePlaceholder: "Type a command…",
  paletteEmpty: "Nothing found",
  cmdShowSidebar: "Show sidebar",
  cmdHideSidebar: "Hide sidebar",
  cmdShowPanel: "Show changes panel",
  cmdHidePanel: "Hide changes panel",
  groupApp: "App",
  groupServer: "Server",
  general: "General",
  generalSub: "Basic app behavior.",
  language: "Interface language",
  languageDesc: "Language of menus and hints",
  autoScroll: "Auto-scroll",
  autoScrollDesc: "Scroll the chat to new messages",
  appearance: "Appearance",
  appearanceSub:
    "Theme and interface density. Themes: {count}, ported from open-source OpenCode (MIT).",
  fontSizeChat: "Chat font size",
  compactMode: "Compact mode",
  compactDesc: "Tighter spacing",
  showSidebarRow: "Show sidebar",
  showSidebarDesc: "Project and session list on the left",
  animations: "Animations",
  animationsDesc: "Smooth unfolding of blocks in the feed",
  shortcuts: "Shortcuts",
  shortcutsSub: "Interface keyboard shortcuts.",
  commandMenuDesc: "Open the command palette",
  providers: "Providers",
  providersSub:
    "Connections to models and services. Keys are stored only on this device and are sent nowhere except the provider itself.",
  savedKeysCount: "Saved keys: {count}",
  addKeyHint: "Add an OpenCode key (Console/Go)",
  keyLabel: "Key {key}",
  requestsShort: "{count} req.",
  keyDisabled: "disabled",
  keyPaused: "paused {seconds}s",
  keyReady: "ready",
  keyAdded: "added {date}",
  newKey: "New key",
  newKeyDesc: "Paste a key and click “Add”. You can add several keys from different accounts.",
  add: "Add",
  delete: "Delete",
  test: "Test",
  keyDuplicate: "This key is already added.",
  keySaved: "The key is saved on this device.",
  keyChecking: "Checking key {key}…",
  keyWorks: "Key {key} works.",
  keyStatus: "Key {key}: provider responded {status}.",
  keyNetwork: "Key {key}: network unavailable ({error}).",
  modelsPage: "Models",
  modelsSub: "Default model for new sessions.",
  defaultModel: "Default model",
  defaultVariant: "Default variant",
  defaultVariantDesc: "How hard the model tries",
  projectsPage: "Projects",
  projectsSub: "Projects open in the app.",
  sessionsCount: "{count} sessions",
  about: "About",
  aboutSub:
    "NeoVan is an open visual clone of the OpenCode interface. Themes and some styling tokens come from the MIT project anomalyco/opencode (see scripts/gen-themes.py). Functionality is not fully wired yet.",
  version: "Version",
  updates: "Updates",
  checkUpdates: "Check for updates",
  updIdle: "The check talks to GitHub releases",
  checking: "Checking…",
  latestVersion: "You're on the latest version ({version})",
  updateAvailableSettings: "Version {version} is available",
  noReleases: "No releases yet",
  updateCheckFailed: "Couldn't check ({message})",
  interfaceRow: "Interface",
  themesRow: "Themes",
  themesValue: "{count} · from OpenCode (MIT)",
};

type Strings = typeof en;

const ru: Strings = {
  newSession: "Новая сессия",
  searchSessions: "Поиск сессий",
  settings: "Настройки",
  recent: "Недавние",
  closeSearch: "Закрыть поиск",
  menu: "Меню",
  sidebar: "Боковая панель",
  minimize: "Свернуть",
  maximize: "Развернуть",
  close: "Закрыть",
  closePanel: "Закрыть панель",
  panel: "Панель",
  more: "Ещё",
  changeProjectIcon: "Сменить иконку проекта",
  projectIcon: "Иконка проекта",
  projectColor: "Цвет проекта",
  rename: "Переименовать",
  renameSession: "Название сессии",
  clearMessages: "Очистить сообщения",
  deleteSession: "Удалить сессию",
  contextTitle: "Оценка размера контекста сессии (токены)",
  sessionChanges: "Изменения сессии",
  noFileChanges: "Файлы пока не изменены.",
  changesAppearHere: "Изменения проекта появятся здесь.",
  askSomething: "Спросите что-нибудь…",
  attachFiles: "Прикрепить файлы",
  send: "Отправить",
  removeFilePrefix: "Убрать",
  attachedFiles: "Прикреплённые файлы",
  attachedFilesList: "Прикреплённые файлы: {names}",
  emptySession: "Новая сессия. Напишите сообщение ниже.",
  working: "Работаю… {seconds} с",
  copied: "Скопировано",
  copy: "Копировать",
  changed: "Изменено",
  filesWord: "файлов",
  updateAvailable: "Доступна новая версия NeoVan — {version}",
  openRelease: "Открыть релиз",
  addKeyFirst:
    "Добавьте ключ OpenCode в Настройки → Провайдеры — и чат начнёт отвечать по-настоящему.",
  emptyResponse: "— пустой ответ от модели.",
  providerHttpError:
    "Провайдер вернул ошибку HTTP {status}. Проверьте модель и ключи в настройках.",
  keysUnavailable:
    "Не удалось выполнить запрос: сохранённые ключи сейчас недоступны. Проверьте их в Настройки → Провайдеры — там есть кнопка «Проверить».",
  systemPrompt:
    "Режим работы: агент {agent}, вариант модели {variant}. Отвечай на языке пользователя.",
  sessionFallback: "Сессия",
  palette: "Командное меню",
  palettePlaceholder: "Команда…",
  paletteEmpty: "Ничего не найдено",
  cmdShowSidebar: "Показать боковую панель",
  cmdHideSidebar: "Скрыть боковую панель",
  cmdShowPanel: "Показать панель изменений",
  cmdHidePanel: "Скрыть панель изменений",
  groupApp: "Приложение",
  groupServer: "Сервер",
  general: "Общие",
  generalSub: "Основные параметры работы приложения.",
  language: "Язык интерфейса",
  languageDesc: "Язык меню и подсказок",
  autoScroll: "Автопрокрутка",
  autoScrollDesc: "Прокручивать чат к новым сообщениям",
  appearance: "Внешний вид",
  appearanceSub:
    "Тема оформления и плотность интерфейса. Темы: {count} шт., портированы из открытого OpenCode (MIT).",
  fontSizeChat: "Размер шрифта чата",
  compactMode: "Компактный режим",
  compactDesc: "Более плотные отступы",
  showSidebarRow: "Показывать боковую панель",
  showSidebarDesc: "Список проектов и сессий слева",
  animations: "Анимации",
  animationsDesc: "Плавное раскрытие блоков в ленте",
  shortcuts: "Клавиши",
  shortcutsSub: "Горячие клавиши интерфейса.",
  commandMenuDesc: "Открыть палитру команд",
  providers: "Провайдеры",
  providersSub:
    "Подключения к моделям и сервисам. Ключи хранятся только на этом устройстве и никуда, кроме самого провайдера, не отправляются.",
  savedKeysCount: "Сохранено ключей: {count}",
  addKeyHint: "Добавьте ключ OpenCode (Console/Go)",
  keyLabel: "Ключ {key}",
  requestsShort: "{count} запр.",
  keyDisabled: "отключён",
  keyPaused: "пауза {seconds} c",
  keyReady: "готов",
  keyAdded: "добавлен {date}",
  newKey: "Новый ключ",
  newKeyDesc: "Вставьте ключ и нажмите «Добавить». Можно добавить несколько ключей разных аккаунтов.",
  add: "Добавить",
  delete: "Удалить",
  test: "Проверить",
  keyDuplicate: "Такой ключ уже добавлен.",
  keySaved: "Ключ сохранён на этом устройстве.",
  keyChecking: "Проверяем ключ {key}…",
  keyWorks: "Ключ {key} работает.",
  keyStatus: "Ключ {key}: провайдер ответил {status}.",
  keyNetwork: "Ключ {key}: сеть недоступна ({error}).",
  modelsPage: "Модели",
  modelsSub: "Модель по умолчанию для новых сессий.",
  defaultModel: "Модель по умолчанию",
  defaultVariant: "Вариант по умолчанию",
  defaultVariantDesc: "Степень старания модели",
  projectsPage: "Проекты",
  projectsSub: "Проекты, открытые в приложении.",
  sessionsCount: "{count} сессий",
  about: "О программе",
  aboutSub:
    "NeoVan — открытый визуальный клон интерфейса OpenCode. Темы и часть токенов оформления взяты из MIT-проекта anomalyco/opencode (см. scripts/gen-themes.py). Функционал пока не подключён.",
  version: "Версия",
  updates: "Обновления",
  checkUpdates: "Проверить обновления",
  updIdle: "Проверка обращается к релизам на GitHub",
  checking: "Проверяем…",
  latestVersion: "У вас последняя версия ({version})",
  updateAvailableSettings: "Доступна версия {version}",
  noReleases: "Релизов пока нет",
  updateCheckFailed: "Не удалось проверить ({message})",
  interfaceRow: "Интерфейс",
  themesRow: "Темы",
  themesValue: "{count} шт. · из OpenCode (MIT)",
};

const DICTS: Record<Lang, Strings> = { en, ru };

interface LangContextValue {
  lang: Lang;
  setLang: (l: Lang) => void;
  t: (key: keyof Strings, vars?: Record<string, string | number>) => string;
}

const LangContext = createContext<LangContextValue | null>(null);

export function LanguageProvider({ children }: { children: ReactNode }) {
  const [lang, setLangState] = useState<Lang>(() => loadLang());

  useEffect(() => {
    localStorage.setItem(LANG_KEY, lang);
    document.documentElement.lang = lang;
  }, [lang]);

  const value: LangContextValue = {
    lang,
    setLang: setLangState,
    t: (key, vars) => {
      let s: string = DICTS[lang][key];
      if (vars) {
        for (const [k, v] of Object.entries(vars)) {
          s = s.replaceAll(`{${k}}`, String(v));
        }
      }
      return s;
    },
  };

  return <LangContext.Provider value={value}>{children}</LangContext.Provider>;
}

export function useLang(): LangContextValue {
  const ctx = useContext(LangContext);
  if (!ctx) throw new Error("useLang must be used inside <LanguageProvider>");
  return ctx;
}
