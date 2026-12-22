// Providers whose own pages offer chat models at no charge, read on 2026-12-22.
// "models": some models cost nothing. "plan": the key works on a free plan. "credit": a monthly or trial allowance.
export interface FreeProvider { id: string; kind: "models" | "plan" | "credit"; keys: string; source: string }

export const FREE_PROVIDERS: FreeProvider[] = [
  { id: "openrouter", kind: "models", keys: "https://openrouter.ai/settings/keys", source: "https://openrouter.ai/docs/faq" },
  { id: "groq", kind: "plan", keys: "https://console.groq.com/keys", source: "https://console.groq.com/docs/rate-limits" },
  { id: "google", kind: "models", keys: "https://aistudio.google.com/apikey", source: "https://ai.google.dev/gemini-api/docs/pricing" },
  { id: "nvidia", kind: "plan", keys: "https://build.nvidia.com/settings/api-keys", source: "https://developer.nvidia.com/nim" },
  { id: "zai", kind: "models", keys: "https://z.ai/manage-apikey/apikey-list", source: "https://docs.z.ai/guides/overview/pricing" },
  { id: "sambanova", kind: "plan", keys: "https://cloud.sambanova.ai/apis", source: "https://docs.sambanova.ai/docs/en/models/rate-limits" },
  { id: "requesty", kind: "models", keys: "https://app.requesty.ai/", source: "https://docs.requesty.ai/features/free-models" },
  { id: "vercel", kind: "credit", keys: "https://vercel.com/dashboard/ai-gateway/api-keys", source: "https://vercel.com/docs/ai-gateway/pricing" },
  { id: "cohere", kind: "credit", keys: "https://dashboard.cohere.com/api-keys", source: "https://docs.cohere.com/docs/rate-limits" },
];

const PLANS = new Set(FREE_PROVIDERS.filter(p => p.kind === "plan").map(p => p.id));
const NAMED = new Set(["zai/glm-4.7-flash", "zai/glm-4.5-flash", "zai/glm-4.6v-flash", "requesty/google/gemma-4-31b-it"]);

// True only when the provider says so. Anything else may cost money and is never picked automatically.
export function isFree(id: string, local: ReadonlySet<string> = new Set()) {
  const [provider, ...rest] = id.toLowerCase().split("/");
  const name = rest.join("/");
  if (!name) return false;
  if (provider === "opencode") return name.endsWith("-free");
  if (provider === "openrouter") return name.endsWith(":free") || name === "openrouter/free";
  if (provider === "google") return /^(gemma-4|gemini-[\d.]+-flash)/.test(name) && !/image|tts|live|audio/.test(name);
  return PLANS.has(provider) || NAMED.has(id.toLowerCase()) || local.has(provider);
}
