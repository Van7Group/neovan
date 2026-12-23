import type { Outcome } from "./providerStore";

// When a model reports its limit, the same work moves to another free model the user connected.
export type Limits = Map<string, number>;
const UNKNOWN_PAUSE = 5 * 60_000;

export function limitedUntil(outcome: Outcome, now = Date.now()): number | undefined {
  if (outcome === 429) return now + UNKNOWN_PAUSE;
  return typeof outcome === "object" ? outcome.until : undefined;
}

// One tryable route. Limits are keyed by `key`, so the same model on another
// profile (or another key) has its own pause and is not skipped with the first.
export interface Candidate<T> { key: string; label: string; value: T }

// Try candidates in order and skip those still paused. Any result other than a limit is final.
// A candidate is provisionally paused while its attempt runs, so parallel chats
// sharing this map cannot all check the same free route before anyone records a limit.
export async function withCandidates<T>(candidates: Candidate<T>[], limits: Limits, stopped: () => boolean,
  attempt: (value: T, retry: boolean) => Promise<Outcome>,
  onAttempt?: (candidate: Candidate<T>, outcome: Outcome) => void): Promise<Outcome> {
  let last: Outcome | undefined;
  let tried = false;
  const seen = new Set<string>();
  const order = candidates.filter(c => !seen.has(c.key) && seen.add(c.key));
  for (const candidate of order) {
    if (stopped()) return "cancelled";
    if ((limits.get(candidate.key) ?? 0) > Date.now()) continue;
    const held = Date.now() + 60 * 60_000;
    limits.set(candidate.key, held);
    let outcome: Outcome;
    try {
      outcome = await attempt(candidate.value, tried);
    } catch (error) {
      if (limits.get(candidate.key) === held) limits.delete(candidate.key);
      throw error;
    }
    tried = true;
    onAttempt?.(candidate, outcome);
    const until = limitedUntil(outcome);
    if (until === undefined) {
      if (limits.get(candidate.key) === held) limits.delete(candidate.key);
      return outcome;
    }
    limits.set(candidate.key, until);
    last = outcome;
  }
  // Everything is paused. Report the moment the first route comes back, by its own name.
  if (!order.length) return 429;
  const next = order.reduce((best, c) => {
    const until = limits.get(c.key) ?? Infinity;
    return until < (limits.get(best.key) ?? Infinity) ? c : best;
  });
  const until = limits.get(next.key) ?? Infinity;
  return Number.isFinite(until) ? { name: next.label, until, free: true } : last ?? 429;
}

export function withFallback(models: string[], limits: Limits, stopped: () => boolean,
  attempt: (model: string, retry: boolean) => Promise<Outcome>): Promise<Outcome> {
  return withCandidates(models.map(model => ({ key: model, label: model, value: model })), limits, stopped, attempt);
}

export interface ProfileCandidate { model: string; profile: number }

// The selected profile first, then every other existing one, without duplicates.
export function rotationOrder(primary: number, profiles: number[]): number[] {
  return [...new Set([primary, ...profiles])];
}

// Worker slots are 1-based. Slot 1 starts on the profile after the lead's, so
// the lead and the first worker do not share an account when one is spare.
export function workerStart(slot: number, count: number): number {
  return count <= 1 ? 0 : ((slot % count) + count) % count;
}

// The same model on the next profile first, then each spare model the same way.
// `start` rotates the profile order (used to spread workers over profiles).
export function profileCandidates(models: string[], profiles: number[], start = 0): Candidate<ProfileCandidate>[] {
  const unique = [...new Set(profiles)];
  if (!unique.length) return [];
  const offset = ((start % unique.length) + unique.length) % unique.length;
  const rotated = [...unique.slice(offset), ...unique.slice(0, offset)];
  return [...new Set(models)].flatMap(model => rotated.map(profile => ({
    key: profile + ":" + model,
    label: model,
    value: { model, profile },
  })));
}
