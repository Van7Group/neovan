import type { Outcome } from "./providerStore";
import { isRefused, readRefusal } from "./refusal.ts";
import { freeModel } from "./remote.ts";

// When a model reports its limit, the same work moves to another free model the user connected.
export type Limits = Map<string, number>;
const UNKNOWN_PAUSE = 5 * 60_000;

// Half a minute after the first failed start of the engine, up to ten minutes later on.
export const retryDelay = (misses: number) => Math.min(10 * 60_000, 30_000 * 2 ** Math.max(0, misses - 1));

export function limitedUntil(outcome: Outcome, now = Date.now()): number | undefined {
  if (outcome === 429) return now + UNKNOWN_PAUSE;
  return typeof outcome === "object" ? outcome.until : undefined;
}

// One tryable route. Limits are keyed by `key`, so the same model on another
// profile (or another key) has its own pause and is not skipped with the first.
export interface Candidate<T> { key: string; label: string; value: T }

// Routes that answer right now, with how many attempts use each. Their hold in the limits is
// not a limit of the provider.
const answering = new WeakMap<Limits, Map<string, { held: number; count: number }>>();
const HOLD = 60 * 60_000;

// Try candidates in order and skip those still paused. A limit moves to the
// next candidate. "unavailable" means the attempt failed before any text or
// tool ran, so replaying it on another profile cannot duplicate work and also
// moves on. "refused:…" is a request this model does not take: the next model may,
// the same one on another profile will not. Everything else is final.
// A route another chat is using now comes last: parallel chats spread over the free
// routes first, but a busy route is no limit, so nobody has to wait for it.
export async function withCandidates<T>(candidates: Candidate<T>[], limits: Limits, stopped: () => boolean,
  attempt: (value: T, retry: boolean) => Promise<Outcome>,
  onAttempt?: (candidate: Candidate<T>, outcome: Outcome) => void): Promise<Outcome> {
  let last: Outcome | undefined;
  let tried = false;
  let partial = false;
  let own: Outcome | undefined;
  const unfit = new Set<string>();
  const seen = new Set<string>();
  if (!answering.has(limits)) answering.set(limits, new Map());
  const active = answering.get(limits)!;
  const order = candidates.filter(c => !seen.has(c.key) && seen.add(c.key));
  const busy = (key: string) => active.has(key) && limits.get(key) === active.get(key)!.held;
  const paused = (key: string) => (limits.get(key) ?? 0) > Date.now() && !busy(key);
  const one = async (candidate: Candidate<T>) => {
    const { key } = candidate;
    let use = active.get(key);
    if (!use) {
      active.set(key, use = { held: Date.now() + HOLD, count: 0 });
      limits.set(key, use.held);
    }
    use.count++;
    try {
      for (let keys = 0; ; keys++) {
        let outcome = await attempt(candidate.value, tried);
        tried = true;
        const more = typeof outcome === "object" && keys < (outcome.another ?? 0) && !stopped();
        if (typeof outcome === "object" && !more) { const { another, ...rest } = outcome; outcome = rest; }
        onAttempt?.(candidate, outcome);
        partial ||= typeof outcome === "object" && !!outcome.partial;
        if (!more) return outcome;
      }
    } finally {
      if (--use.count === 0) {
        active.delete(key);
        if (limits.get(key) === use.held) limits.delete(key);
      }
    }
  };
  const later: Candidate<T>[] = [];
  for (const list of [order, later]) for (const candidate of list) {
    if (stopped()) return "cancelled";
    if (unfit.has(candidate.label) || paused(candidate.key)) continue;
    if (list === order && busy(candidate.key)) { later.push(candidate); continue; }
    const outcome = await one(candidate);
    const until = limitedUntil(outcome);
    // A stalled model may answer on another route; the caller hands over what was done.
    const refusal = isRefused(outcome) ? readRefusal(outcome) : undefined;
    if (until === undefined && !refusal && outcome !== "unavailable" && outcome !== "stalled") return outcome;
    if (until !== undefined) limits.set(candidate.key, until);
    last = outcome;
    if (refusal) {
      // Money belongs to the account, everything else to the model.
      if (refusal.status !== 402) unfit.add(candidate.label);
      if (candidate.label === order[0].label) own = outcome;
    }
  }
  // Everything is paused. Report the moment the first route comes back, by its own name.
  if (!order.length) return 429;
  if (last === "stalled") return last;
  const until = (c: Candidate<T>) => paused(c.key) ? limits.get(c.key)! : Infinity;
  // Waiting for a limit does not help a request the chosen model does not take.
  if (own !== undefined && !order.some(c => c.label === order[0].label && paused(c.key))) return own;
  const next = order.reduce((best, c) => until(c) < until(best) ? c : best);
  return Number.isFinite(until(next)) ? { name: next.label, until: until(next), free: freeModel(next.label), ...(partial ? { partial: true } : {}) } : last ?? 429;
}

export function withFallback(models: string[], limits: Limits, stopped: () => boolean,
  attempt: (model: string, retry: boolean) => Promise<Outcome>): Promise<Outcome> {
  return withCandidates(models.map(model => ({ key: model, label: model, value: model })), limits, stopped, attempt);
}

// Every currently paused route across all profiles and models, soonest first.
// This is only what the providers have told us so far; nobody reports the
// remaining server quota itself.
export function limitSummary(limits: Limits, now = Date.now()) {
  const routes = [...limits.entries()]
    .filter(([key, until]) => until > now && !answering.get(limits)?.has(key))
    .sort((a, b) => a[1] - b[1])
    .map(([key, until]) => ({ key, until }));
  return { paused: routes.length, next: routes[0], routes };
}

// A pause key is "profile:model" (see profileCandidates). Split it so the
// settings summary can show "Profile N: model" instead of the raw key. An
// unexpected shape (e.g. a bare model key from withFallback) keeps the model
// slug and reports no profile.
export function routeLabel(key: string): { profile: number | null; model: string } {
  const m = /^(\d+):(.+)$/.exec(key);
  return m ? { profile: Number(m[1]), model: m[2] } : { profile: null, model: key };
}

// The same pauses by model, as people think of them: which model, on how many accounts, until when.
export function limitedModels(limits: Limits, now = Date.now()) {
  const models = new Map<string, { profile: number | null; until: number }[]>();
  for (const { key, until } of limitSummary(limits, now).routes) {
    const { profile, model } = routeLabel(key);
    models.set(model, [...models.get(model) ?? [], { profile, until }]);
  }
  return [...models].map(([model, routes]) => ({ model, routes, until: routes[0].until }));
}

// When a model comes back, if every one of these profiles has reached its limit.
export function modelBack(limits: Limits, model: string, profiles: number[], now = Date.now()): number | undefined {
  const found = limitedModels(limits, now).find(m => m.model === model)?.routes.filter(r => profiles.includes(r.profile!)) ?? [];
  return found.length && found.length === new Set(profiles).size ? found[0].until : undefined;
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
