// The chat decides its own shape from the request itself: no mode picker.
// - "plan": the user asked for a plan only, nothing to change yet.
// - "team": a large multi-part job. The lead plans, workers run in parallel,
//   the lead reviews. Only used when a local project is open.
// - "chat": everything else. The agent plans or implements internally.
export type AutoMode = "chat" | "plan" | "team";

// \w and \b know only Latin letters, so Russian endings are spelled out as [а-яё].
// "окрестратор" is a common misspelling of "оркестратор".
const TEAM_WORDS = /(о(?:рк|кр)естратор|orchestrator|субагент|подагент|под-агент|несколько агентов|параллельн[а-яё]* агент|раздели[а-яё]* на задач)/i;
const PLAN_WORDS = /(составь|сделай|нужен|разработай|только)\s+план|спланируй|планируй|(?:склади|зроби|потрібен|розроби|лише|тільки)\s+план|сплануй|плануй|(?:fă|fa|fă-mi|întocmește|alcătuiește|doar)\s+(?:un\s+)?plan|planific[ăa]|план\s+(по|для|реализац|внедрен)|^\s*план(?![а-яё])|plan\s+(only|how|the|for)\b|how\s+(should|do)\s+we\b/i;
const DO_WORDS = /(реализуй|внедр[а-яё]+|исправь|почини|напиши код|измени|добавь|удали|перепиши|implement|fix|build|change|add|remove|refactor|write the code|scaffold|реалізуй|виправ|полагодь|зміни|додай|видали|перепиши|напиши код|implementeaz[ăa]|repar[ăa]|corecteaz[ăa]|schimb[ăa]|modific[ăa]|adaug[ăa]|șterge|rescrie)/i;
// A list is a job for several agents only when it asks for work. A shopping list does not.
const WORK_WORDS = /(провер|найд[иё]|найти|изучи|созда[йт]|сдела[йт]|обнов|протестир|добав|исправ|почин|удал|перепи|перенес|настро|опиши|сравни|собер|перевір|знайд|вивч|створ|зроб|онов|протест|дода|виправ|видал|налашт|порівня|verific|caut[ăa]|creeaz|actualiz|testeaz|adaug|repar|șterg|configur|compar|check|find|review|update|create|write|test|add|fix|remove|rename|move|build|implement|change|refactor|document|investigate|set up)/i;
const COMPLEX_WORDS = /(рефактор\w*|архитектур\w*|миграц\w*|по всему проект\w*|во всех файл\w*|в нескольких файл\w*|весь проект|все файлы проекта|refactor\w*|architect\w*|migrat\w*|across (the|all)|multiple files|entire (project|codebase)|whole project|redesign|overhaul)/gi;
const FILE_PATH = /[\w.-]+(?:\/[\w.-]+)*\.(?:ts|tsx|js|jsx|mjs|cjs|rs|py|go|java|c|cpp|h|css|html|md|json|toml|ya?ml)\b/gi;

const FILE_NAME = new RegExp(FILE_PATH.source, "i");

export function decideMode(rawText: string): AutoMode {
  const text = rawText.trim();
  if (!text) return "chat";
  if (TEAM_WORDS.test(text)) return "team";

  // A plan request stays read-only unless the same message also asks to implement.
  if (PLAN_WORDS.test(text) && !DO_WORDS.test(text.replace(PLAN_WORDS, ""))) return "plan";

  const lines = text.split("\n").filter(line => line.trim());
  const named = lines.filter(line => /^\s*(?:task|задач[а-яё]*|завдання|job|sarcin[ăa])\s*\d*\s*[:.)-]/i.test(line)).length;
  const listed = lines.filter(line => /^\s*(?:\d+[.)]|[-*•✓])\s+/.test(line)).length;
  if (named >= 3 || (named + listed >= 3 && (WORK_WORDS.test(text) || DO_WORDS.test(text) || lines.some(line => FILE_NAME.test(line))))) return "team";

  const paths = new Set(text.match(FILE_PATH) ?? []);
  if (paths.size >= 3) return "team";

  const complexHits = (text.match(COMPLEX_WORDS) ?? []).length;
  if (complexHits >= 2 && text.length >= 140) return "team";
  if (complexHits >= 1 && text.length >= 450) return "team";

  // Long briefs with several independent sentences are multi-part jobs.
  const sentences = text.split(/[.!?;]\s+/).filter(part => part.trim().length >= 20).length;
  if (text.length >= 600 && sentences >= 3) return "team";
  if (text.length >= 2500) return "team";
  return "chat";
}
