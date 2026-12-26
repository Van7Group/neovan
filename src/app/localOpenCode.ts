import { recentImages } from "./carry.ts";
import { readQuestions, summary, type Question, type Reply } from "./questions.ts";
import { Channel, invoke } from "@tauri-apps/api/core";
import type { ChatMessage } from "./protocols";
import type { Outcome } from "./providerStore";
import type { chatModels } from "./provider";
import type { Approval } from "./agent";
import { freeModel, serverFailure } from "./remote.ts";
import { refused as refusedAs } from "./refusal.ts";

// An explicit disconnect wins. Never substitute an account for a missing saved one.
export function startupProfile(ids: number[], saved: number, preference: string | null, direct: boolean) {
  if (preference === "0" || (preference !== "1" && direct)) return;
  if (saved) return ids.includes(saved) ? saved : undefined;
  return ids[0] ?? (preference === "1" ? 0 : undefined);
}

// Continuation turns per scope (profile, model, chat, folder, mode), so parallel
// chats never take each other's live session. The native side has the same slots.
export const LEAD_SLOTS = 3;
// Agents of one Orchestrator run. The run of each chat has agents of its own on the native
// side (TEAM and TEAMS in opencode.rs), so several runs work at once and stop alone.
export const TEAM_SIZE = 6;
export const teamWorker = (chat: number, agent: number) => (chat - 1) * TEAM_SIZE + agent;
// Reserved lead pool for next-message hints. A worker pool would reject the
// project-less hint prompt, and a chat slot would block a real message.
export const SUGGESTION_SLOT = LEAD_SLOTS + 1;
// Marks a prompt whose trailing JSON carries base64 images for the native side.
export const IMAGE_PREFIX = "\u0001NVIMG1:";
const cursors = new Map<string, string>();

// How many keys the user stored for each provider. The native side moves to the next one
// when a key is limited or turned down, so the same request can go on with it.
let keyCounts: Record<string, number> = {};
export const setKeyCounts = (counts: Record<string, number>) => { keyCounts = counts; };
const keyProblem = (code: string) => /^(rate_limited|http:40[123])(:|$)|:credit$/.test(code);

export function forgetCursor(predicate: (scope: unknown[]) => boolean) {
  for (const key of [...cursors.keys()]) {
    try {
      if (predicate(JSON.parse(key) as unknown[])) cursors.delete(key);
    } catch { /* foreign keys are not ours */ }
  }
}

// Keeps copies of edited files for undo. Paths are as the engine reports them.
export interface Touch {
  before: (paths: string[]) => Promise<void>;
  after: (paths: string[]) => Promise<void>;
}

// What the agent is doing right now. The words around it are up to the interface.
export type StepKind = "read" | "search" | "edit" | "run" | "fetch" | "web" | "use" | "busy" | "limit" | "check" | "away";
export interface Step { kind: StepKind; text: string; id?: string }

interface Project {
  root: string;
  mode: string;
  // Write workers only: project-relative files or folders the agent may change.
  scope?: string[];
  approve: (item: Approval) => Promise<boolean>;
  // Undefined when the chat was stopped, an empty reply when the user skipped.
  question?: (questions: Question[]) => Promise<Reply | undefined>;
  close: () => void;
  refresh: () => void;
  touch?: Touch;
  // Notes of the project for a new engine session.
  memory?: () => Promise<string>;
  step?: (now?: Step) => void;
  // A picture of a page the agent opened, JPEG in base64.
  picture?: (data: string) => void;
  // A finished tool call, with file contents when it was an edit.
  done?: (tool: { name: string; ok: boolean; edit?: { path: string; before: string; after: string } }) => void;
}

interface Tool {
  toolCallId: string;
  kind: string;
  form?: unknown;
  name?: string;
  title?: string;
  rawInput: { command?: string; cwd?: string; path?: string; query?: string; url?: string; start?: string; steps?: unknown[] };
  content?: { type: string; path: string; oldText?: string; newText?: string }[];
  locations?: { path: string }[];
}

// Files an approved tool is about to change. Shell commands do not name theirs.
function touched(tool: Tool) {
  if (!["edit", "move", "delete"].includes(tool.kind)) return [];
  return [...new Set([...tool.locations ?? [], ...tool.content?.filter(c => c.type === "diff") ?? []].map(c => c.path).filter(Boolean))];
}

export type EngineStage = "enginePrepare" | "engineLaunch" | "engineInit" | "engineSession" | "engineRetry";
type Progress = { stage: EngineStage | "engineReady" };
type OnStage = (stage?: EngineStage) => void;
type Event = string | Progress | { permission: number; tool: Tool } | { finished: string; status: string; picture?: string | null }
  | { step: string; kind: string; name: string; target: string } | { busy: number };

const oneLine = (text: string) => text.replace(/\s+/g, " ").trim().slice(0, 200);
// The tool of the app itself that opens a page, see site.mjs.
const SITE = "neovan-site_open";
const webTool = (name?: string) => name === "websearch" || name === "webfetch";
// The native side only lets through tools of servers the user added.
const serverTool = (tool: Tool) => tool.kind === "other" && !webTool(tool.name);

export function describeStep(event: { kind: string; name: string; target: string }): Step {
  const kind: StepKind = event.name === "websearch" ? "web" : event.name === "webfetch" || event.name === SITE ? "fetch"
    : event.kind === "execute" ? "run" : event.kind === "read" || event.kind === "search" ? event.kind
    : ["edit", "move", "delete"].includes(event.kind) ? "edit" : "use";
  return { kind, text: oneLine(kind === "use" ? event.name : event.target || event.name) };
}

export function engineFailure(error: unknown): "engineTimeout" | "engineDisconnected" | undefined {
  if (error === "timeout") return "engineTimeout";
  if (error === "exited" || error === "pipe" || error === "unavailable") return "engineDisconnected";
  return undefined;
}

export async function localCatalog(profile = 0, progress?: OnStage): Promise<ReturnType<typeof chatModels>> {
  cursors.clear();
  const stream = new Channel<Progress>();
  stream.onmessage = ({ stage }) => progress?.(stage === "engineReady" ? undefined : stage);
  // A reloaded WebView can request discovery before the previous native lease
  // has been released. Only retry rejected discovery calls, never chat turns.
  const discover = () => invoke<{ id: string; name: string }[]>("local_opencode", {
    profile, model: null, prompt: null, stream,
  });
  let rows: Awaited<ReturnType<typeof discover>>;
  const deadline = Date.now() + 300_000;
  for (let delay = 250; ; delay = Math.min(2000, delay * 2)) {
    try {
      rows = await discover();
      break;
    } catch (error) {
      if (error !== "busy") throw error;
      if (Date.now() >= deadline) throw "timeout";
      progress?.("engineSession");
      await new Promise(resolve => setTimeout(resolve, delay));
    }
  }
  return rows.map(({ id, name }) => ({
    id, name, value: "acp:" + id, kind: "chat", provider: "OpenCode ACP", ready: 1,
  }));
}

function preview(tool: Tool): Approval {
  const input = tool.rawInput;
  const label = tool.kind + ": " + (input.path || tool.title || tool.toolCallId);
  if (webTool(tool.name)) {
    const target = input.query ?? input.url ?? "";
    return { kind: "web", label: target, text: target, native: true };
  }
  if (tool.name === SITE) {
    const label = String(input.url ?? "").trim(), start = String(input.start ?? "").trim();
    const steps = Array.isArray(input.steps) && input.steps.length ? JSON.stringify(input.steps, null, 2) : "";
    // Starting the site's server is a command like any other.
    return { kind: start ? "run" : "site", label, text: [start, steps].filter(Boolean).join("\n") || label, native: true };
  }
  if (serverTool(tool)) return { kind: "mcp", label: tool.name ?? label, text: JSON.stringify(input, null, 2), native: true };
  if (tool.kind === "execute") {
    return { kind: "run", label: input.cwd || "PowerShell", text: input.command!, native: true };
  }
  if (tool.kind === "read" || tool.kind === "search") {
    return { kind: "read", label, text: JSON.stringify(input, null, 2), native: true };
  }
  const changes = tool.content?.filter(c => c.type === "diff") ?? [];
  const change = changes[0];
  if (changes.length === 1 && typeof change.newText === "string") {
    return { kind: "write", label: change.path, before: change.oldText, text: change.newText, native: true };
  }
  return { kind: "write", label, text: JSON.stringify({ input, changes }, null, 2), native: true };
}

// Everything an engine session that has seen nothing yet needs to know.
export function wholePrompt(history: ChatMessage[], notes: string) {
  const turns = history.filter(m => m.role !== "system");
  return notes + (turns.length > 1
    ? "Continue the conversation. Answer the last user message.\n" + JSON.stringify(turns.map(({ role, content }) => ({ role, content })))
    : turns[turns.length - 1].content);
}

const WRONG_REQUEST = new Set(["prompt", "turn", "scope", "worker_scope", "worker", "slot"]);

// The short class of a native error for the reply's log. Anything else may hold private text.
export const failureCode = (error: unknown) =>
  typeof error === "string" && /^[a-z_]{2,24}(:\d{1,12}(:[a-z]{2,12})?)?$/.test(error) ? error : "unknown";

export async function localChat(id: string, history: ChatMessage[], display: (text: string) => void,
  stopped: () => boolean, profile = 0, chat = "", project?: Project, worker?: number, progress?: OnStage,
  slot?: number, failure?: (code: string) => void): Promise<Outcome> {
  let text = "";
  const scope = JSON.stringify([profile, id, chat, project?.root, project?.mode]);
  const parent = !worker && chat && history.length > 2 ? cursors.get(scope) ?? null : null;
  if (!worker) cursors.delete(scope);
  const turn = crypto.randomUUID();
  const tools = new Map<string, Tool>();
  const steps = new Map<string, Step>();
  const showStep = () => project?.step?.([...steps.values()].at(-1));
  let approved = 0;
  let busy = false;
  let closed = false;
  // The app itself could not go on, which is neither a decision of the user nor of the model.
  let broken = false;
  const handle = async (event: Event) => {
    if (closed || stopped()) return;
    if (typeof event !== "string" && "busy" in event) {
      busy = true;
      project?.step?.({ kind: "busy", text: "" });
      return;
    }
    if (busy) { busy = false; showStep(); }
    if (typeof event === "string") {
      display(text += event);
      return;
    }
    if ("stage" in event) {
      progress?.(event.stage === "engineReady" ? undefined : event.stage);
      return;
    }
    if ("step" in event) {
      steps.set(event.step, { ...describeStep(event), id: turn + event.step });
      showStep();
      return;
    }
    if ("finished" in event) {
      if (steps.delete(event.finished)) showStep();
      const tool = tools.get(event.finished);
      if (!tool) return;
      tools.delete(event.finished);
      const edited = touched(tool);
      if (edited.length) void project?.touch?.after(edited);
      if (!["read", "search"].includes(tool.kind) && !webTool(tool.name)) project?.refresh();
      // Scripts span many lines. Only one line is an action, the rest would show up as reply text.
      const name = oneLine(tool.kind === "execute" ? tool.rawInput.command ?? "shell"
        : tool.name === "websearch" ? "web: " + tool.rawInput.query
        : tool.name === SITE ? "page: " + tool.rawInput.url
        : serverTool(tool) ? tool.name ?? tool.kind : tool.rawInput.path || tool.title || tool.kind);
      const change = tool.content?.find(c => c.type === "diff" && typeof c.newText === "string");
      const ok = event.status === "completed";
      if (ok && event.picture && tool.name === SITE) project?.picture?.(event.picture);
      project?.done?.({ name, ok,
        edit: ok && change ? { path: change.path, before: change.oldText ?? "", after: change.newText! } : undefined });
      if (worker && ok) return;
      text += (text && !text.endsWith("\n") ? "\n" : "") +
        (event.status === "completed" ? "✓ " : "✗ ") + name + "\n";
      display(text);
      return;
    }
    const { permission, tool } = event;
    if (tool.kind === "question") {
      const questions = readQuestions(tool.form);
      const answer = questions && project?.question ? await project.question(questions) : {};
      if (closed || stopped()) return;
      if (answer) {
        approved++;
        const said = summary(questions ?? [], answer);
        const gap = text && !text.endsWith("\n") ? "\n\n" : "";
        if (gap + said) display(text += gap + said);
      }
      await invoke("answer_opencode", { id: permission, allow: !!answer, answer: answer ?? null, ...(worker ? { worker } : slot ? { slot } : {}) });
      return;
    }
    let allow = false;
    if (project && (project.mode === "Build" || ["read", "search"].includes(tool.kind) || webTool(tool.name))) {
      allow = await project.approve(preview(tool));
    }
    if (closed || stopped()) return;
    const paths = allow ? touched(tool) : [];
    if (paths.length && project?.touch) {
      await project.touch.before(paths);
      if (closed || stopped()) return;
    }
    if (allow) { approved++; tools.set(tool.toolCallId, tool); }
    await invoke("answer_opencode", { id: permission, allow, ...(worker ? { worker } : slot ? { slot } : {}) });
  };
  const submit = async (previous: string | null) => {
    const notes = previous ? "" : await project?.memory?.() ?? "";
    if (stopped()) throw "closed";
    const stream = new Channel<Event>();
    stream.onmessage = event => { void handle(event).catch(async () => {
      if (closed || stopped()) return;
      broken = true;
      // Turning down the question ends only this request. Stopping the pool would also end
      // the other agents, which share its process.
      if (typeof event !== "string" && "permission" in event) {
        await invoke("answer_opencode", { id: event.permission, allow: false, ...(worker ? { worker } : slot ? { slot } : {}) }).catch(() => stopLocal(worker, slot));
      }
    }); };
    const turns = history.filter(m => m.role !== "system");
    const base = previous ? turns[turns.length - 1].content : wholePrompt(history, notes);
    // Photos travel as ACP image blocks. The native side recognises this
    // prefix, strips it, and attaches the blocks to the prompt (opencode.rs).
    // A new engine session has not seen the pictures of earlier messages.
    const lastImages = previous ? turns[turns.length - 1].images : recentImages(turns);
    const prompt = lastImages?.length
      ? IMAGE_PREFIX + JSON.stringify({ text: base, images: lastImages })
      : base;
    for (;;) {
      try {
        return await invoke("local_opencode", {
          profile, model: id, prompt, stream, parent: previous, turn,
          ...(worker ? { worker } : slot ? { slot } : {}),
          ...(project && { root: project.root, build: project.mode === "Build",
            ...(project.scope && { scope: project.scope }) }),
        });
      } catch (error) {
        // An agent of another run is changing the same files. Nothing was sent yet, so wait for it.
        if (error !== "conflict") throw error;
        await new Promise(resolve => setTimeout(resolve, 1000));
        if (stopped()) throw "closed";
      }
    }
  };
  const others = Math.max(0, (keyCounts[id.split("/")[0]] ?? 1) - 1);
  // When the first of the keys comes back, once all of them have reached their limit.
  let soonest = Infinity;
  const limitOf = (error: unknown) => /^rate_limited(?::(\d+))?$/.exec(String(error));
  try {
    let previous = parent;
    for (let used = 0; ;) {
      try { await submit(previous); break; }
      catch (error) {
        if (stopped() || text || tools.size || approved) throw error;
        if (previous && error === "restore") { previous = null; continue; }
        const limit = limitOf(error);
        if (limit?.[1]) soonest = Math.min(soonest, Date.now() + Number(limit[1]));
        if (used >= others || !keyProblem(String(error))) throw error;
        used++;
        previous = null;
      }
    }
    if (stopped()) return "cancelled";
    if (!worker && chat && text) cursors.set(scope, turn);
    return "ok";
  } catch (error) {
    if (stopped()) return "cancelled";
    if (broken) { failure?.("handler"); return "localError"; }
    if (error === "denied") return "cancelled";
    failure?.(failureCode(error));
    // The agent kept asking for a tool or a path it may not use. The user stopped nothing.
    if (error === "tool_denied") return "toolDenied";
    // The model ended its turn halfway. Asking again elsewhere would spend another request.
    if (error === "interrupted") return "interrupted";
    // The server could not be used at all. Another model or profile would fail the same way.
    if (serverFailure(error)) return error;
    // The app could not read the photos of this message, so no profile or model can take it.
    if (error === "images") return "badImage";
    // The model answered with nothing, most often a refusal. That is its answer,
    // so the same request does not go on to other profiles and models.
    if (error === "empty_reply") return "emptyReply";
    // The request itself is wrong. It would fail the same way on every profile and model.
    if (WRONG_REQUEST.has(String(error))) return "localError";
    // Nothing reached the user and no approved tool ran yet: this exact prompt
    // has not started anywhere, so another profile may safely take it over.
    const progressed = !!text || tools.size > 0 || approved > 0;
    const limit = limitOf(error), free = freeModel(id);
    const refused = /^http:(4\d\d)(?::([a-z]{2,12}))?$/.exec(String(error));
    // Cut off in the middle: the caller lets another profile or model go on
    // with a note of what was already done (see carry.ts).
    if (error === "stalled") return progressed ? "stalled" : "unavailable";
    if (progressed && (limit || refused?.[1] === "429")) {
      return { name: id, until: Date.now() + Number(limit?.[1] ?? 5 * 60_000), free, partial: true, ...(others && { another: others }) };
    }
    if (refused) {
      const code = Number(refused[1]);
      if (progressed || code === 429) return code;
      return code === 401 || code === 403 ? "unavailable" : refusedAs(code, refused[2]);
    }
    // Without a time from the provider the pause is ours, and the reply says so.
    if (limit) return { name: id, until: Number.isFinite(soonest) ? soonest : Date.now() + 5 * 60_000, free, ...(!Number.isFinite(soonest) && { estimated: true }) };
    return progressed ? engineFailure(error) ?? "localError" : "unavailable";
  } finally {
    closed = true;
    project?.close();
  }
}

// With no worker and no slot this stops every native pool (disconnect, key change).
// A worker or slot stops only that pool, so parallel chats keep running.
export function stopLocal(worker?: number, slot?: number) {
  if (!worker && !slot) cursors.clear();
  void invoke("stop_opencode", {
    ...(worker ? { worker } : {}), ...(slot ? { slot } : {}),
  }).catch(() => {});
}
