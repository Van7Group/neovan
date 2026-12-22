import { Channel, invoke } from "@tauri-apps/api/core";
import type { ChatMessage } from "./protocols";
import type { Outcome } from "./providerStore";
import type { chatModels } from "./provider";
import type { Approval } from "./agent";

// An explicit disconnect wins. Never substitute an account for a missing saved one.
export function startupProfile(ids: number[], saved: number, preference: string | null, direct: boolean) {
  if (preference === "0" || (preference !== "1" && direct)) return;
  if (saved) return ids.includes(saved) ? saved : undefined;
  return ids[0] ?? (preference === "1" ? 0 : undefined);
}

let cursor: { scope: string; turn: string } | undefined;

interface Project {
  root: string;
  mode: string;
  // Write workers only: project-relative files or folders the agent may change.
  scope?: string[];
  approve: (item: Approval) => Promise<boolean>;
  close: () => void;
  refresh: () => void;
  // A finished tool call, with file contents when it was an edit.
  done?: (tool: { name: string; ok: boolean; edit?: { path: string; before: string; after: string } }) => void;
}

interface Tool {
  toolCallId: string;
  kind: string;
  title?: string;
  rawInput: { command?: string; cwd?: string; path?: string };
  content?: { type: string; path: string; oldText?: string; newText?: string }[];
}

export type EngineStage = "enginePrepare" | "engineLaunch" | "engineInit" | "engineSession" | "engineRetry";
type Progress = { stage: EngineStage | "engineReady" };
type OnStage = (stage?: EngineStage) => void;
type Event = string | Progress | { permission: number; tool: Tool } | { finished: string; status: string };

export function engineFailure(error: unknown): "engineTimeout" | "engineDisconnected" | undefined {
  if (error === "timeout") return "engineTimeout";
  if (error === "exited" || error === "pipe" || error === "unavailable") return "engineDisconnected";
  return undefined;
}

export async function localCatalog(profile = 0, progress?: OnStage): Promise<ReturnType<typeof chatModels>> {
  cursor = undefined;
  const stream = new Channel<Progress>();
  stream.onmessage = ({ stage }) => progress?.(stage === "engineReady" ? undefined : stage);
  // A reloaded WebView can request discovery before the previous native lease
  // has been released. Only retry rejected discovery calls, never chat turns.
  const discover = () => invoke<{ id: string; name: string }[]>("local_opencode", {
    profile, model: null, prompt: null, stream,
  });
  let rows: Awaited<ReturnType<typeof discover>>;
  const deadline = Date.now() + 120_000;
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

export async function localChat(id: string, history: ChatMessage[], display: (text: string) => void,
  stopped: () => boolean, profile = 0, chat = "", project?: Project, worker?: number, progress?: OnStage): Promise<Outcome> {
  let text = "";
  const scope = JSON.stringify([profile, id, chat, project?.root, project?.mode]);
  const parent = !worker && chat && cursor?.scope === scope && history.length > 2 ? cursor.turn : null;
  if (!worker) cursor = undefined;
  const turn = crypto.randomUUID();
  const tools = new Map<string, Tool>();
  let closed = false;
  const handle = async (event: Event) => {
    if (closed || stopped()) return;
    if (typeof event === "string") {
      display(text += event);
      return;
    }
    if ("stage" in event) {
      progress?.(event.stage === "engineReady" ? undefined : event.stage);
      return;
    }
    if ("finished" in event) {
      const tool = tools.get(event.finished);
      if (!tool) return;
      tools.delete(event.finished);
      if (!["read", "search"].includes(tool.kind)) project?.refresh();
      const name = tool.kind === "execute" ? tool.rawInput.command ?? "shell" : tool.rawInput.path || tool.title || tool.kind;
      const change = tool.content?.find(c => c.type === "diff" && typeof c.newText === "string");
      const ok = event.status === "completed";
      project?.done?.({ name: name.split("\n")[0].slice(0, 200), ok,
        edit: ok && change ? { path: change.path, before: change.oldText ?? "", after: change.newText! } : undefined });
      if (worker && ok) return;
      text += (text && !text.endsWith("\n") ? "\n" : "") +
        (event.status === "completed" ? "✓ " : "✗ ") + name + "\n";
      display(text);
      return;
    }
    const { permission, tool } = event;
    let allow = false;
    if (project && (project.mode === "Build" || ["read", "search"].includes(tool.kind))) {
      allow = await project.approve(preview(tool));
    }
    if (closed || stopped()) return;
    if (allow) tools.set(tool.toolCallId, tool);
    await invoke("answer_opencode", { id: permission, allow, ...(worker && { worker }) });
  };
  const submit = (previous: string | null) => {
    const stream = new Channel<Event>();
    stream.onmessage = event => { void handle(event).catch(() => stopLocal()); };
    const turns = history.filter(m => m.role !== "system");
    const prompt = !previous && turns.length > 1
      ? "Continue the conversation. Answer the last user message.\n" + JSON.stringify(turns)
      : turns[turns.length - 1].content;
    return invoke("local_opencode", {
      profile, model: id, prompt, stream, parent: previous, turn, ...(worker && { worker }),
      ...(project && { root: project.root, build: project.mode === "Build",
        ...(project.scope && { scope: project.scope }) }),
    });
  };
  try {
    try {
      await submit(parent);
    } catch (error) {
      if (!parent || error !== "restore" || stopped() || text) throw error;
      await submit(null);
    }
    if (stopped()) return "cancelled";
    if (!worker && chat && text) cursor = { scope, turn };
    return "ok";
  } catch (error) {
    if (stopped() || error === "denied") return "cancelled";
    const limit = /^rate_limited(?::(\d+))?$/.exec(String(error));
    const refused = /^http:(4\d\d)$/.exec(String(error));
    if (refused) return Number(refused[1]);
    if (limit) return limit[1] ? { name: id, until: Date.now() + Number(limit[1]), free: true } : 429;
    return engineFailure(error) ?? "localError";
  } finally {
    closed = true;
    project?.close();
  }
}

export function stopLocal() {
  cursor = undefined;
  void invoke("stop_opencode").catch(() => {});
}
