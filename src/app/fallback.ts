import type { Outcome } from "./providerStore";

// When a model reports its limit, the same work moves to another free model the user connected.
export type Limits = Map<string, number>;
const UNKNOWN_PAUSE = 5 * 60_000;

export function limitedUntil(outcome: Outcome, now = Date.now()): number | undefined {
  if (outcome === 429) return now + UNKNOWN_PAUSE;
  return typeof outcome === "object" ? outcome.until : undefined;
}

// Try models in order and skip those still paused. Any result other than a limit is final.
export async function withFallback(models: string[], limits: Limits, stopped: () => boolean,
  attempt: (model: string, retry: boolean) => Promise<Outcome>): Promise<Outcome> {
  let last: Outcome | undefined;
  let tried = false;
  const order = [...new Set(models)];
  for (const model of order) {
    if (stopped()) return "cancelled";
    if ((limits.get(model) ?? 0) > Date.now()) continue;
    const outcome = await attempt(model, tried);
    tried = true;
    const until = limitedUntil(outcome);
    if (until === undefined) return outcome;
    limits.set(model, until);
    last = outcome;
  }
  // Everything is paused. Report the moment the first model comes back.
  const until = Math.min(...order.map(model => limits.get(model) ?? Infinity));
  return Number.isFinite(until) ? { name: order[0], until, free: true } : last ?? 429;
}
