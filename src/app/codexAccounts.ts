import type { CodexProfile } from "./codex";

// The address of the account says more than "Codex 3". Two profiles of one account keep their names.
export function profileTitles(profiles: CodexProfile[], emails: Record<string, string>): Record<string, string> {
  const count = new Map<string, number>();
  for (const { id } of profiles) if (emails[id]) count.set(emails[id], (count.get(emails[id]) ?? 0) + 1);
  return Object.fromEntries(profiles.map(({ id, name }) => {
    const email = emails[id];
    return [id, !email ? name : count.get(email)! > 1 ? `${email} (${name})` : email];
  }));
}

export function savedEmails(raw: string | null): Record<string, string> {
  try {
    return Object.fromEntries(Object.entries(JSON.parse(raw ?? "{}") as Record<string, unknown>)
      .filter(([id, email]) => /^[\w-]+$/.test(id) && typeof email === "string" && email)) as Record<string, string>;
  } catch { return {}; }
}

const plans: Record<string, string> = { free: "Free", go: "Go", plus: "Plus", pro: "Pro", prolite: "Pro Lite", promax: "Pro Max", team: "Team" };
export function planName(plan?: string | null) {
  if (!plan) return undefined;
  return plans[plan] ?? (/business/.test(plan) ? "Business" : /^ent/.test(plan) ? "Enterprise" : /^edu/.test(plan) ? "Edu" : undefined);
}

// "5 hours", "7 days" in the language of the window.
export function periodName(minutes: number | null | undefined, lang: string) {
  if (!minutes || !Number.isFinite(minutes) || minutes <= 0) return undefined;
  const [value, unit] = minutes < 60 ? [minutes, "minute"] : minutes < 1440 ? [minutes / 60, "hour"] : [minutes / 1440, "day"];
  return new Intl.NumberFormat(lang, { style: "unit", unit: unit as string, unitDisplay: "long", maximumFractionDigits: 0 }).format(value as number);
}

export const percentLeft = (used: number) => Math.min(100, Math.max(0, Math.round(100 - used)));
