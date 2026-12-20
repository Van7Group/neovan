import { httpFetch, loadKeys, pickKeyIndex, saveKeys, type KeyRecord } from "./keys";
import {
  available, CATALOG, readCatalog, readRate, retryAt,
  type Connection, type ListedModel,
} from "./provider";
import { buildRequest, readReply, type ChatMessage, type ReplyUsage } from "./protocols";

const MINUTE = 60_000;

async function getInfo<T>(url: string, record: KeyRecord, parse: (data: unknown) => T) {
  try {
    const res = await httpFetch(url, {
      headers: { Authorization: "Bearer " + record.secret },
      signal: AbortSignal.timeout(15_000),
      cache: "no-store",
    });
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

function finish(k: KeyRecord, m: ListedModel, res?: Response, usage?: ReplyUsage): KeyRecord {
  const now = Date.now();
  const status = res?.status ?? 0;
  const pause = status === 429 ? retryAt(res?.headers.get("retry-after") ?? null, now)
    : !res || status >= 500 ? now + 15_000 : 0;
  return {
    ...k,
    requests: k.requests + 1,
    lastStatus: status,
    lastModel: m.name,
    lastRequestAt: now,
    cooldownUntil: pause,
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
export type Outcome = "ok" | "unavailable" | "interrupted" | "cancelled" | number;

const USER_STOP = "user-stop";

// One source of truth for Settings, the composer and in-flight requests.
// Apply each result to the current record by ID, never a captured array index.
export class ProviderStore {
  private state: Snapshot = { connections: loadKeys().map(record => ({ record })), saveFailed: false };
  private listeners = new Set<Listener>();
  private queue = new Set<string>();
  private running = 0;
  private sessions = new Map<string, string>();
  private active?: { id: string; controller: AbortController };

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

  add(secret: string) {
    if (!secret || this.state.connections.some(c => c.record.secret === secret)) return false;
    const record: KeyRecord = {
      id: crypto.randomUUID(), secret, addedAt: Date.now(), requests: 0, disabled: false, cooldownUntil: 0,
    };
    this.commit([...this.state.connections, { record }], true);
    this.refresh(record.id);
    return true;
  }

  remove(id: string) {
    this.queue.delete(id);
    if (this.active?.id === id) this.cancel();
    this.commit(this.state.connections.filter(c => c.record.id !== id), true);
  }

  cancel() {
    this.active?.controller.abort(USER_STOP);
  }

  // Backwards-compatible name used by the stop button in App.
  stopChat() { this.cancel(); }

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
    const result = await getInfo(CATALOG, current.record, readCatalog);
    this.patch(id, c => {
      const denied = result.error === 401 || result.error === 403;
      return {
        models: result.data ?? (denied ? undefined : c.models),
        checkedAt: Date.now(),
        refreshing: false,
        catalogError: result.error,
        record: result.error === 401 || (result.data && c.record.disabled)
          ? { ...c.record, disabled: result.error === 401 } : c.record,
      };
    });
  }

  // Refresh only metadata. No paid chat requests are made to discover models.
  start() {
    let catalogAt = 0;
    const poll = () => {
      if (document.hidden || !navigator.onLine) return;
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

  async chat(sid: string, value: string, keyId: string, history: ChatMessage[], onText: (text: string) => void): Promise<Outcome> {
    if (this.active) return "unavailable";
    const session = this.sessions.get(sid) ?? crypto.randomUUID();
    this.sessions.set(sid, session);
    const pending = new Set(this.state.connections.map(c => c.record.id).filter(id => !keyId || id === keyId));
    let last: Outcome = "unavailable";
    let limitedAttempts = 0;
    while (pending.size) {
      const list = this.state.connections;
      const now = Date.now();
      const idx = pickKeyIndex(list.map(c => pending.has(c.record.id) &&
        !!c.models?.some(m => m.value === value && available(c, m, now))));
      if (idx < 0) break;
      const { record, models } = list[idx];
      const m = models?.find(x => x.value === value);
      if (!m?.route) break;
      const { id } = record;
      pending.delete(id);
      const { protocol, base, output } = m.route;
      const req = buildRequest(protocol, m.id, history, output);
      const controller = new AbortController();
      const { signal } = controller;
      this.active = { id, controller };
      const timeout = setTimeout(() => controller.abort(), 10 * MINUTE);
      let res: Response | undefined;
      try {
        res = await httpFetch(base + req.path, {
          method: "POST",
          headers: { ...req.headers, Authorization: "Bearer " + record.secret, "x-opencode-session": session },
          body: JSON.stringify(req.body),
          signal,
        });
        if (signal.aborted) {
          void res.body?.cancel().catch(() => {});
          signal.throwIfAborted();
        }
        if (res.ok) {
          const usage = await readReply(protocol, res, text => {
            // A buffered event can arrive after the user stops the stream.
            signal.throwIfAborted();
            onText(text);
          });
          signal.throwIfAborted();
          this.patch(id, c => ({ record: finish(c.record, m, res, usage) }));
          return "ok";
        }
        await res.body?.cancel().catch(() => {});
        signal.throwIfAborted();
        this.patch(id, c => ({ record: finish(c.record, m, res) }));
        last = res.status;
        // A 429 limit is usually shared by the workspace/model, not per key:
        // one retry on another key is reasonable, burning the whole pool is not.
        if (res.status === 429 && ++limitedAttempts >= 2) return last;
        if (![401, 403, 429].includes(res.status) && res.status < 500) return last;
      } catch {
        if (signal.reason === USER_STOP) {
          // Count the attempt but don't mark the provider unavailable or failed.
          this.patch(id, c => ({ record: { ...c.record, requests: c.record.requests + 1 } }));
          return "cancelled";
        }
        this.patch(id, c => ({ record: finish(c.record, m, res) }));
        // Never replay a turn after an ambiguous disconnect or a partial reply.
        return "interrupted";
      } finally {
        clearTimeout(timeout);
        this.active = undefined;
      }
    }
    return last;
  }
}
