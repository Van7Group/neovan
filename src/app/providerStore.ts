import { httpFetch, keyOrder, loadKeys, rememberKey, saveKeys, type KeyRecord, type ModelPause } from "./keys";
import {
  available, catalogURL, effortOptions, PROVIDERS, type ProviderId, readCatalog, readRate, modelPause, sourceName,
  type Connection, type ListedModel,
} from "./provider";
import { buildRequest, readReply, type ChatMessage, type ReplyUsage } from "./protocols";
import { providerError } from "./providerError";
import { refused } from "./refusal";

const MINUTE = 60_000;

async function getInfo<T>(url: string, record: KeyRecord, parse: (data: unknown) => T) {
  try {
    const res = await httpFetch(url, {
      headers: { Authorization: "Bearer " + record.secret },
      signal: AbortSignal.timeout(15_000),
      cache: "no-store",
    }, record.provider);
    if (!res.ok) {
      await res.body?.cancel().catch(() => {});
      return { error: res.status };
    }
    try {
      return { data: parse(await res.json()) };
    } catch {
      return { error: -1 };
    }
  } catch {
    return { error: 0 };
  }
}

function total(old: number | undefined, delta: number | undefined) {
  return delta === undefined ? old : (old ?? 0) + delta;
}

function countAttempt(k: KeyRecord, firstStep: boolean) {
  return { ...k, requests: k.requests + 1, messages: (k.messages ?? 0) + Number(firstStep) };
}

function migratePause(k: KeyRecord, models: ListedModel[]) {
  if (k.lastStatus !== 429 || !k.cooldownUntil) return k;
  const active = k.cooldownUntil > Date.now();
  const matches = models.filter(m => m.route && m.name === k.lastModel);
  const modelPauses = { ...k.modelPauses };
  // Not clear which model was limited: the whole key keeps waiting as it did.
  if (active && matches.length !== 1) return k;
  if (active) {
    modelPauses[matches[0].value] = { name: matches[0].name, until: k.cooldownUntil, estimated: true };
  }
  return { ...k, cooldownUntil: 0, modelPauses };
}

function finish(k: KeyRecord, m: ListedModel, firstStep: boolean, res?: Response, usage?: ReplyUsage, limit?: ModelPause): KeyRecord {
  const now = Date.now();
  const status = res?.status ?? 0;
  const modelPauses = Object.fromEntries(Object.entries(k.modelPauses ?? {}).filter(([, p]) => p.until > now));
  if (limit) modelPauses[m.value] = limit;
  return {
    ...countAttempt(k, firstStep),
    modelPauses,
    lastStatus: status,
    lastModel: m.name,
    lastRequestAt: now,
    cooldownUntil: !res || status >= 500 ? now + 15_000 : 0,
    disabled: k.disabled || status === 401,
    requestRate: res && readRate(res.headers, "requests", now),
    tokenRate: res && readRate(res.headers, "tokens", now),
    successes: (k.successes ?? 0) + Number(!!usage),
    failures: (k.failures ?? 0) + Number(!usage),
    limited: (k.limited ?? 0) + Number(status === 429),
    input: total(k.input, usage?.input),
    output: total(k.output, usage?.output),
  };
}

type Snapshot = { connections: Connection[]; saveFailed: boolean };
type Listener = () => void;
export type Outcome = `ssh${string}` | `refused:${string}` | "engineTimeout" | "stalled" | "engineDisconnected" | "localError" | "toolDenied" | "badImage" | "emptyReply" | "cutReply" | "ok" | "unavailable" | "interrupted" | "cancelled" | number | ModelPause;

const USER_STOP = "user-stop";

// One source of truth for Settings, the composer and in-flight requests.
// Apply each result to the current record by ID, never a captured array index.
export class ProviderStore {
  private state: Snapshot = { connections: loadKeys().map(record => ({ record })), saveFailed: false };
  private listeners = new Set<Listener>();
  private queue = new Set<string>();
  private running = 0;
  private sessions = new Map<string, string>();
  private active = new Map<string, { id: string; controller: AbortController }>();

  snapshot = () => this.state;
  subscribe = (listener: Listener) => {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  };

  private commit(connections: Connection[], persist = false) {
    const saveFailed = persist ? !saveKeys(connections.map(c => c.record)) : this.state.saveFailed;
    this.state = { connections, saveFailed };
    for (const listener of this.listeners) listener();
  }

  private find(id: string) {
    return this.state.connections.find(c => c.record.id === id);
  }

  private patch(id: string, change: (c: Connection) => Partial<Connection>) {
    const current = this.find(id);
    if (!current) return;
    const next = { ...current, ...change(current) };
    this.commit(this.state.connections.map(c => c === current ? next : c), next.record !== current.record);
  }

  add(secret: string, provider: ProviderId = "opencode") {
    if (!PROVIDERS.some(p => p.id === provider) || !secret || this.state.connections.some(c => c.record.secret === secret)) return false;
    const record: KeyRecord = {
      id: crypto.randomUUID(), secret, provider, addedAt: Date.now(), requests: 0, disabled: false, cooldownUntil: 0,
    };
    this.commit([...this.state.connections, { record }], true);
    this.refresh(record.id);
    return true;
  }

  remove(id: string) {
    this.queue.delete(id);
    for (const [sid, entry] of this.active) if (entry.id === id) this.cancel(sid);
    this.commit(this.state.connections.filter(c => c.record.id !== id), true);
  }

  cancel(sid?: string) {
    if (sid) this.active.get(sid)?.controller.abort(USER_STOP);
    else for (const entry of this.active.values()) entry.controller.abort(USER_STOP);
  }

  // Stop one chat by its session id; without an id, stop them all.
  stopChat(sid?: string) { this.cancel(sid); }

  refresh(id?: string) {
    for (const c of this.state.connections) {
      if (id && c.record.id !== id) continue;
      if (c.refreshing) continue;
      this.queue.add(c.record.id);
      this.patch(c.record.id, () => ({ refreshing: true }));
    }
    this.drain();
  }

  private drain() {
    while (this.running < 2 && this.queue.size) {
      const id = this.queue.values().next().value!;
      this.queue.delete(id);
      this.running++;
      void this.check(id).finally(() => {
        this.running--;
        this.drain();
      });
    }
  }

  private async check(id: string) {
    const current = this.find(id);
    if (!current) return;
    const result = await getInfo(catalogURL(current.record.provider), current.record, data => readCatalog(data, current.record.provider));
    this.patch(id, c => {
      const record = result.data ? migratePause(c.record, result.data) : c.record;
      const denied = result.error === 401 || result.error === 403;
      return {
        models: result.data ?? (denied ? undefined : c.models),
        checkedAt: Date.now(),
        refreshing: false,
        catalogError: result.error,
        record: result.error === 401 || (result.data && record.disabled)
          ? { ...record, disabled: result.error === 401 } : record,
      };
    });
  }

  // Refresh only metadata. No paid chat requests are made to discover models.
  start() {
    let catalogAt = 0;
    const poll = () => {
      // A start straight into the tray needs the first list too, planned tasks choose from it.
      if (document.hidden && catalogAt || !navigator.onLine) return;
      const now = Date.now();
      if (now - catalogAt >= 15 * MINUTE) {
        catalogAt = now;
        this.refresh();
      }
    };
    const first = window.setTimeout(poll, 0);
    const timer = window.setInterval(poll, MINUTE);
    document.addEventListener("visibilitychange", poll);
    window.addEventListener("online", poll);
    return () => {
      clearTimeout(first);
      clearInterval(timer);
      document.removeEventListener("visibilitychange", poll);
      window.removeEventListener("online", poll);
    };
  }

  async chat(sid: string, value: string, keyId: string, history: ChatMessage[], onText: (text: string) => void, firstStep = true, variant = "Auto"): Promise<Outcome> {
    if (this.active.has(sid)) return "unavailable";
    const session = this.sessions.get(sid) ?? crypto.randomUUID();
    this.sessions.set(sid, session);
    const list = this.state.connections.filter(c => !keyId || c.record.id === keyId);
    const now = Date.now();
    const paused = modelPause(list, value, now);
    if (paused) return paused;
    const ready = (id: string) => list.some(c => c.record.id === id && !!c.models?.some(m => m.value === value && available(c, m, now)));
    // Round-robin order from the picked key on: when a key answers with a limit
    // (429), a refusal (401/402/403) or a server error before any reply text, the
    // same turn continues on the next ready key instead of ending there. A
    // route-wide client restriction is not per-key, so it never rotates.
    const order = keyOrder(this.state.connections.map(c => c.record.id), ready);
    if (!order.length) return "unavailable";
    // Parallel chats start on different keys.
    rememberKey(order[0]);
    const controller = new AbortController();
    const { signal } = controller;
    // Counted from the last piece of text, so a long answer that keeps coming is not cut off.
    let timeout: ReturnType<typeof setTimeout> | undefined;
    const alive = () => { clearTimeout(timeout); timeout = setTimeout(() => controller.abort(), 10 * MINUTE); };
    alive();
    let counted = false;
    let bestLimit: ModelPause | undefined;
    let last: Outcome | undefined;
    try {
      for (const next of order) {
        if (signal.aborted) break;
        // A key that was removed while an earlier one was tried is not used any more.
        const live = this.find(next);
        if (!live) continue;
        const { record, models } = live;
        const m = models?.find(x => x.value === value);
        if (!m?.route) continue;
        const { id } = record;
        const { protocol, base, output } = m.route;
        const effort = variant !== "Auto" && effortOptions(m).includes(variant) ? variant.toLowerCase() : undefined;
        const req = buildRequest(protocol, m.id, history, output, effort, record.provider === "openrouter");
        const headers: Record<string, string> = { ...req.headers, Authorization: "Bearer " + record.secret };
        if ((record.provider ?? "opencode") === "opencode") headers["x-opencode-session"] = session;
        this.active.set(sid, { id, controller });
        const stepFirst = firstStep && !counted;
        let res: Response | undefined;
        try {
          res = await httpFetch(base + req.path, {
            method: "POST",
            headers,
            body: JSON.stringify(req.body),
            signal,
          }, record.provider);
          if (signal.aborted) {
            void res.body?.cancel().catch(() => {});
            signal.throwIfAborted();
          }
          if (res.ok) {
            const usage = await readReply(protocol, res, text => {
              // A buffered event can arrive after the user stops the stream.
              signal.throwIfAborted();
              alive();
              onText(text);
            });
            signal.throwIfAborted();
            this.patch(id, c => ({ record: finish(c.record, m, stepFirst, res, usage) }));
            rememberKey(id);
            return usage.cut ? "cutReply" : "ok";
          }
          const failure = await providerError(res, Date.now(), signal);
          signal.throwIfAborted();
          const limit = failure.until === undefined ? undefined : {
            name: m.name + " (" + sourceName(m) + ")", until: failure.until,
            estimated: !!failure.estimated, free: failure.reason === "free", clientHint: failure.reason === "client",
          };
          this.patch(id, c => ({ record: finish(c.record, m, stepFirst, res, undefined, limit) }));
          counted = true;
          last = res.status < 400 || res.status >= 500 || [401, 403, 429].includes(res.status) ? res.status : refused(res.status, failure.why);
          if (limit && (!bestLimit || limit.until < bestLimit.until)) bestLimit = limit;
          const rotate = failure.reason !== "client" &&
            ([401, 402, 403, 429].includes(res.status) || res.status >= 500);
          if (!rotate) return limit ?? last;
        } catch {
          if (signal.reason === USER_STOP) {
            // Count the attempt but don't mark the provider unavailable or failed.
            this.patch(id, c => ({ record: countAttempt(c.record, stepFirst) }));
            return "cancelled";
          }
          this.patch(id, c => ({ record: finish(c.record, m, stepFirst, res) }));
          // Never replay a turn after an ambiguous disconnect or a partial reply.
          return "interrupted";
        }
      }
      if (signal.reason === USER_STOP) return "cancelled";
      return bestLimit ?? last ?? "unavailable";
    } finally {
      clearTimeout(timeout);
      if (this.active.get(sid)?.controller === controller) this.active.delete(sid);
    }
  }
}
