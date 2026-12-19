import type { Block, ProjectItem } from "../types";

export const initialProjects: ProjectItem[] = [
  {
    id: "my-app",
    name: "my-app",
    dot: "#4f83cc",
    icon: "code",
    sessions: [
      { id: "welcome", title: "Welcome", letter: "W" },
      { id: "login-bug", title: "Fix the login bug", letter: "F" },
    ],
  },
  {
    id: "website",
    name: "website",
    dot: "#7fb069",
    icon: "globe",
    sessions: [{ id: "landing", title: "Redesign the landing page", letter: "R" }],
  },
  {
    id: "scripts",
    name: "scripts",
    dot: "#e8a33d",
    icon: "terminal",
    sessions: [
      { id: "report", title: "Automate the daily report", letter: "A" },
      { id: "cleanup", title: "Clean up old files", letter: "C" },
    ],
  },
];

export const seedBlocks: Block[] = [
  { type: "user", text: "привет" },
  { type: "assistant", text: "Привет! Чем могу помочь?" },
  {
    type: "user",
    text: "Собери интерфейс чата: сессии слева, сообщения по центру, поле ввода снизу. Пока без настоящего ядра — только вид.",
  },
  {
    type: "assistant",
    text: "Делаю макет: тёмная тема, слева список сессий, в центре лента, внизу композер с выбором агента и модели.",
  },
  {
    type: "tools",
    segs: [
      { t: "Выполнено " },
      { t: "5", b: true },
      { t: " команд · Прочитано " },
      { t: "3", b: true },
      { t: " файла" },
    ],
  },
  { type: "changed", count: 7 },
  {
    type: "assistant",
    text: "Продолжаю: пишу сам интерфейс — панель сессий, чат, композер и настройки.",
  },
  { type: "changed", count: 3 },
  { type: "note", text: "Прервано" },
];

export const agents = ["Build", "Plan", "Explore"];

export interface ModelOption {
  id: string;
  name: string;
}

export const models: ModelOption[] = [
  { id: "claude-sonnet-4-6", name: "Claude Sonnet 4.6" },
  { id: "gpt-5.5", name: "GPT 5.5" },
  { id: "gemini-3.8-flash", name: "Gemini 3.8 Flash" },
  { id: "deepseek-v4.1-flash", name: "DeepSeek V4.1 Flash" },
  { id: "muse-ember-1.1-free", name: "Muse Ember 1.1 Free" },
];

export const variants = ["Max", "High", "Medium", "Low"];
