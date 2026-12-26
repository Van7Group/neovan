// Artificial Analysis Intelligence Index v5.1. Offline reference, 2026-12-22.
// https://artificialanalysis.ai/models/deepseek-v4-1-flash (1214)
// https://artificialanalysis.ai/models/deepseek-v4-1-flash-1017
// https://artificialanalysis.ai/models/muse-ember-1-1
// https://artificialanalysis.ai/models/tencent-hy4-flash
// https://artificialanalysis.ai/models/nemotron-3-5-super-vl
export const baseline: Record<string, number> = {
  "deepseek-v4-1-flash-1214": 38,
  "deepseek-v4-1-flash-1017": 31,
  "muse-ember-1-1": 37,
  "hy4-flash": 22,
  "nemotron-3-5-super-vl": 13,
};

export type RatingSet = { updated: number; version: number | null; scores: Record<string, number> };
type Model = { id: string; name?: string };

function normalize(s: string) {
  return s.toLowerCase().trim().replace(/^opencode(?: api)?\s*\/\s*/, "")
    .replace(/(?:\s+\(free\)|[ -]free)$/, "")
    .replace(/^(?:tencent|meta|nvidia|xiaomi)[ -]+/, "")
    .replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
}

// OpenCode reuses its generic ID for successive releases. A dated name or
// identifier is required. Never guess a revision from the current leaderboard.
export function ratingKey(model: Model) {
  const id = normalize(model.id);
  const name = normalize(model.name ?? "");
  const base = "deepseek-v4-1-flash";
  if (id === base || id.startsWith(base + "-")) {
    const dated = /^deepseek-v4-1-flash-\d{4}$/;
    if (id !== base && !dated.test(id)) return;
    if (name && name !== base && !dated.test(name)) return;
    if (dated.test(id) && dated.test(name) && id !== name) return;
    return dated.test(id) ? id : dated.test(name) ? name : undefined;
  }
  // Preserve additional version tokens in the display name, even for new models.
  if (!name || name === id || id.startsWith(name + "-")) return id;
  if (name.startsWith(id + "-")) return name;
}

export function scoreFor(model: Model, scores: Record<string, number>) {
  const key = ratingKey(model);
  if (key && Object.hasOwn(scores, key) && Number.isFinite(scores[key])) return scores[key];
}

const NOT_CHAT = /whisper|tts|guard|embed|image|audio|live|orpheus/i;

// The engine sends `reasoning_format` to every Groq model but gpt-oss, and models without
// reasoning answer with HTTP 400. Such a model can be chosen by hand, never automatically.
const FITS = (id: string) => !id.startsWith("groq/") || /^groq\/(openai\/gpt-oss-|qwen\/qwen3)/.test(id);
const automatic = (m: Model) => !NOT_CHAT.test(m.id) && FITS(m.id);

// Models to move to when one reaches its limit: free only, rated ones first, then one per provider.
export function spareModels(models: (Model & { ready: number; free?: boolean })[], scores = baseline, count = 5): string[] {
  const usable = models.filter(m => m.ready && m.free === true && automatic(m));
  const rated = usable.map(m => ({ id: m.id, score: scoreFor(m, scores) }));
  const provider = (id: string) => id.split("/")[0];
  const known = rated.filter(m => m.score !== undefined).sort((a, b) => b.score! - a.score!).map(m => m.id);
  const seen = new Set(known.map(provider));
  const others = rated.filter(m => m.score === undefined && !seen.has(provider(m.id)) && seen.add(provider(m.id))).map(m => m.id);
  // Different providers have different limits, so they come before a second model of the same one.
  const first = [...known.filter((id, i) => known.findIndex(x => provider(x) === provider(id)) === i), ...others];
  const rest = [...known, ...rated.filter(m => m.score === undefined).map(m => m.id)].filter(id => !first.includes(id));
  return [...first, ...rest].slice(0, count);
}

// A model that did not do the work itself: another family first, then the best rated. Never a paid one.
export function reviewerFor<T extends Model & { ready: number; value?: string; free?: boolean }>(models: T[], author: T, scores = baseline): T | undefined {
  const family = (id: string) => id.split("/").at(-1)!.split(/[-.:]/)[0].toLowerCase();
  const other = (m: T) => Number(family(m.id) !== family(author.id));
  return models.filter(m => m.ready && m.free === true && m.id !== author.id && automatic(m))
    .sort((a, b) => other(b) - other(a) || (scoreFor(b, scores) ?? -1) - (scoreFor(a, scores) ?? -1))[0];
}

export type TeamChoice = { lead?: string; worker?: string };

export function teamModels<T extends Model & { ready: number; value?: string; free?: boolean }>(
  models: T[], selected: T, scores = baseline, chosen: TeamChoice = {},
) {
  const ranked = models.flatMap(model => {
    const score = scoreFor(model, scores);
    // Never spend money on the user's behalf: paid models are only used when chosen by hand.
    return model.ready && model.free === true && FITS(model.id) && score !== undefined ? [{model, score}] : [];
  }).sort((a,b) => b.score - a.score);
  // A manual choice wins while that model is still offered. Otherwise the ranking decides.
  const pick = (value?: string) => value ? models.find(m => m.value === value && m.ready) : undefined;
  const best = ranked[0]?.model ?? (selected.free === false ? models.find(m => m.ready && m.free && automatic(m)) : undefined) ?? selected;
  const next = ranked.find(item => item.score < ranked[0].score)?.model ?? best;
  return { lead: pick(chosen.lead) ?? best, worker: pick(chosen.worker) ?? next };
}

type Page = {
  intelligence_index_version: number;
  pagination: { page: number; total_pages: number; has_more: boolean };
  data: { name: string; slug: string; evaluations: { artificial_analysis_intelligence_index: number | null } }[];
};

function benchmarkKey(name: string, slug: string) {
  const label = normalize(name.replace(/\s*\((?:max|high|medium|low|xhigh|thinking|reasoning|non-reasoning|no reasoning|minimal|default)\)$/i, ""));
  const id = normalize(slug.replace(/-(?:max|high|medium|low|xhigh|thinking|reasoning|non-reasoning|minimal|default)$/i, ""));
  // Prefer the published model name over an undated AA slug, but reject
  // conflicting explicit revisions and unversioned DeepSeek records.
  if (label.startsWith("deepseek-v4-1-flash") || id.startsWith("deepseek-v4-1-flash")) {
    return ratingKey({ id, name: label });
  }
  return label;
}

// Fetch the entire leaderboard, independent of the user's projects and catalog.
// Like the offline reference, use the highest published score per revision.
export async function downloadRatings(fetchPage: (page: number) => Promise<unknown>): Promise<RatingSet> {
  const scores: Record<string, number> = Object.create(null);
  let version = 0, pages = 1;
  for (let page = 1; page <= pages; page++) {
    const response = await fetchPage(page) as Page;
    const p = response?.pagination;
    if (page === 1) {
      version = response?.intelligence_index_version;
      pages = p?.total_pages;
    }
    if (!Number.isFinite(version) || version <= 0 || version !== response?.intelligence_index_version ||
        !Number.isInteger(pages) || pages < 1 || pages > 50 || p?.page !== page ||
        p.total_pages !== pages || p.has_more !== (page < pages) ||
        !Array.isArray(response.data) || !response.data.length) throw Error("invalid");
    for (const row of response.data) {
      const value = row?.evaluations?.artificial_analysis_intelligence_index;
      if (value === null) continue;
      if (typeof row?.name !== "string" || typeof row.slug !== "string" ||
          !Number.isFinite(value) || value < 0 || value > 100) throw Error("invalid");
      const key = benchmarkKey(row.name, row.slug);
      if (key) scores[key] = Math.max(scores[key] ?? 0, value);
    }
  }
  if (!Object.keys(scores).length) throw Error("invalid");
  return {updated: Date.now(), version, scores};
}

export function readRatings(raw: string | null): RatingSet | undefined {
  try {
    const r = JSON.parse(raw ?? "null");
    if (r && Number.isFinite(r.updated) && r.updated > 0 && r.updated <= Date.now() &&
        (r.version === null || (Number.isFinite(r.version) && r.version > 0)) && r.scores && !Array.isArray(r.scores) &&
        typeof r.scores === "object" && Object.keys(r.scores).length &&
        Object.values(r.scores).every(s => typeof s === "number" && Number.isFinite(s) && s >= 0 && s <= 100)) return r;
  } catch { /* A damaged cache never replaces the offline reference. */ }
}

// Read only the visible leaderboard. Never mount remote markup in the WebView.
function cellText(cell: string) {
  return cell.replace(/<[^>]*>/g, " ").replace(/&nbsp;|&#160;/gi, " ").replace(/\s+/g, " ").trim();
}

export function publicRatings(html: string): RatingSet {
  if (!html || html.length > 5 * 1024 * 1024) throw Error("invalid");
  const content = html.replace(/<(script|style|template)\b[^>]*>[\s\S]*?<\/\1>/gi, "")
    .replace(/<!--[\s\S]*?-->/g, "").replace(/<svg\b[^>]*>[\s\S]*?<\/svg>/gi, "");
  for (const [table] of content.matchAll(/<table\b[^>]*>[\s\S]*?<\/table>/gi)) {
    const scores: Record<string, number> = Object.create(null);
    let model = -1, index = -1;
    for (const [row] of table.matchAll(/<tr\b[^>]*>[\s\S]*?<\/tr>/gi)) {
      const headers = Array.from(row.matchAll(/<th\b[^>]*>([\s\S]*?)<\/th>/gi), m => cellText(m[1]));
      if (headers.length) {
        model = headers.indexOf("Model");
        index = headers.indexOf("Artificial Analysis Intelligence Index");
        continue;
      }
      if (model < 0 || index < 0) continue;
      const cells = Array.from(row.matchAll(/<td\b[^>]*>([\s\S]*?)<\/td>/gi), m => m[1]);
      if (!cells[model] || !cells[index]) throw Error("invalid");
      const raw = cellText(cells[index]);
      if (["--", "N/A", "—", "-"].includes(raw)) continue;
      if (!/^\d{1,3}(?:\.\d+)?$/.test(raw) || Number(raw) > 100) throw Error("invalid");
      const slug = row.match(/href=["']\/models\/([a-z0-9.-]+)\/?["']/i)?.[1];
      if (!slug) continue;
      // Effort is a badge, not a model revision. Keep numeric suffixes.
      const name = cellText(cells[model].replace(/<span\b[^>]*>\s*(?:max|xhigh|high|medium|low|minimal|thinking|reasoning|non-reasoning|default)\s*<\/span>/gi, ""));
      const key = benchmarkKey(name, slug);
      if (key) scores[key] = Math.max(scores[key] ?? 0, Number(raw));
    }
    // Reject a partial table or an unrelated leaderboard before replacing the cache.
    if (Object.keys(scores).length >= 10 && Object.keys(scores).some(key =>
      Object.hasOwn(baseline, key) || /^deepseek-v4-1-flash-\d{4}$/.test(key))) {
      return {updated: Date.now(), version: null, scores};
    }
  }
  throw Error("invalid");
}
