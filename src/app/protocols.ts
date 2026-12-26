// Protocols advertised by OpenCode Console for text chat. The caller owns
// authentication and chooses the trusted base URL for the selected model.
export type Protocol = "chat-completions" | "responses" | "messages" | "generate-content";
// Base64 image bytes without the data: prefix, plus their media type.
export type ImagePart = { mediaType: string; data: string };
export type ChatMessage = { role: "system" | "user" | "assistant"; content: string; images?: ImagePart[] };

const dataUrl = (image: ImagePart) => `data:${image.mediaType};base64,${image.data}`;
export type ReplyUsage = { input?: number; output?: number;
  // The model stopped at its length limit.
  cut?: boolean; };

export function buildRequest(
  protocol: Protocol,
  modelId: string,
  history: ChatMessage[],
  outputLimit?: number,
  effort?: string,
  nestedReasoning = false,
): { path: string; headers: Record<string, string>; body: unknown } {
  const headers = { "Content-Type": "application/json" };
  const system = history.filter((m) => m.role === "system").map((m) => m.content).join("\n\n");
  const turns = history.filter((m) => m.role !== "system");
  // Images ride along only when present, so text-only requests stay byte-identical.
  const hasImages = history.some(m => m.images?.length);
  switch (protocol) {
    case "chat-completions":
      return {
        path: "/chat/completions",
        headers,
        body: { model: modelId, messages: hasImages ? history.map(m => m.images?.length ? {
          role: m.role, content: [{ type: "text", text: m.content },
            ...m.images.map(image => ({ type: "image_url", image_url: { url: dataUrl(image) } }))],
        } : { role: m.role, content: m.content }) : history, stream: true, stream_options: { include_usage: true },
          ...(effort && (nestedReasoning ? { reasoning: { effort } } : { reasoning_effort: effort })),
        },
      };
    case "responses":
      return {
        path: "/responses",
        headers,
        body: { model: modelId, instructions: system || undefined, stream: true, store: false,
          input: hasImages ? turns.map(m => m.images?.length ? {
            role: m.role, content: [{ type: "input_text", text: m.content },
              ...m.images.map(image => ({ type: "input_image", image_url: dataUrl(image) }))],
          } : { role: m.role, content: m.content }) : turns,
          ...(effort && { reasoning: { effort } }),
        },
      };
    case "messages":
      return {
        path: "/messages",
        headers: { ...headers, "anthropic-version": "2023-06-01" },
        body: {
          model: modelId,
          system: system || undefined,
          messages: hasImages ? turns.map(m => m.images?.length ? {
            role: m.role, content: [{ type: "text", text: m.content },
              ...m.images.map(image => ({ type: "image", source: { type: "base64", media_type: image.mediaType, data: image.data } }))],
          } : { role: m.role, content: m.content }) : turns,
          max_tokens: count(outputLimit) && outputLimit > 0 ? outputLimit : 8192,
          stream: true,
        },
      };
    case "generate-content":
      return {
        path: `/models/${encodeURIComponent(modelId)}:streamGenerateContent?alt=sse`,
        headers,
        body: {
          systemInstruction: system ? { parts: [{ text: system }] } : undefined,
          contents: turns.map(({ role, content, images }) => ({
            role: role === "assistant" ? "model" : "user",
            parts: [{ text: content },
              ...(images?.map(image => ({ inline_data: { mime_type: image.mediaType, data: image.data } })) ?? [])],
          })),
        },
      };
  }
}

type WireUsage = {
  prompt_tokens?: number;
  completion_tokens?: number;
  input_tokens?: number;
  output_tokens?: number;
  promptTokenCount?: number;
  candidatesTokenCount?: number;
  thoughtsTokenCount?: number;
  opencode?: { tokens?: { input?: number; output?: number } };
};

function count(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

// Usage snapshots are cumulative. In particular, Messages may supply the
// input at message_start and the final output at message_delta.
function mergeUsage(result: ReplyUsage, raw?: WireUsage) {
  if (!raw) return;
  const billed = raw.opencode?.tokens;
  const input = billed?.input ?? raw.input_tokens ?? raw.prompt_tokens ?? raw.promptTokenCount;
  const geminiOutput = count(raw.candidatesTokenCount)
    ? raw.candidatesTokenCount + (count(raw.thoughtsTokenCount) ? raw.thoughtsTokenCount : 0)
    : undefined;
  const output = billed?.output ?? raw.output_tokens ?? raw.completion_tokens ?? geminiOutput;
  if (count(input)) result.input = input;
  if (count(output)) result.output = output;
}

type Part = { stop_reason?: string; type?: string; text?: string; thought?: boolean; refusal?: string };
type ChatDelta = { content?: string; refusal?: string };
type WireReply = {
  type?: string;
  error?: unknown;
  usage?: WireUsage;
  choices?: { delta?: ChatDelta; message?: ChatDelta; finish_reason?: string }[];
  delta?: string | Part;
  status?: string;
  stop_reason?: string;
  incomplete_details?: { reason?: string };
  response?: WireReply;
  output?: { type: string; content?: Part[] }[];
  message?: { usage?: WireUsage };
  content_block?: Part;
  content?: Part[];
  candidates?: { content?: { parts?: Part[] }; finishReason?: string }[];
  usageMetadata?: WireUsage;
  promptFeedback?: { blockReason?: string };
};

// UTF-8 characters, lines and events can all straddle network chunks.
async function* streamEvents(body: ReadableStream<Uint8Array>) {
  const reader = body.getReader();
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let buffer = "";
  let data: string[] = [];
  try {
    for (;;) {
      const { done, value } = await reader.read();
      buffer += decoder.decode(value, { stream: !done });
      const lines = buffer.split("\n");
      buffer = done ? "" : lines.pop()!;
      if (done) lines.push("");
      for (const raw of lines) {
        const line = raw.replace(/\r$/, "");
        if (line.startsWith("event:") && line.slice(6).trim() === "error") throw new Error();
        if (line.startsWith("data:")) data.push(line.slice(5).replace(/^ /, ""));
        if (line || !data.length) continue;
        const payload = data.join("\n").trim();
        data = [];
        if (payload === "[DONE]") {
          yield "done" as const;
          return;
        }
        if (payload) yield JSON.parse(payload) as WireReply;
      }
      if (done) return;
    }
  } finally {
    void reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

export async function readReply(
  protocol: Protocol,
  response: Response,
  onText: (fullText: string) => void,
): Promise<ReplyUsage> {
  let text = "";
  let completed = false;
  const usage: ReplyUsage = {};
  const append = (delta?: string) => {
    if (typeof delta !== "string" || !delta) return;
    text += delta;
    onText(text);
  };

  const accept = (event: WireReply) => {
    if (event.error || event.type === "error") throw new Error();
    switch (protocol) {
      case "chat-completions": {
        const choice = event.choices?.[0];
        const part = choice?.delta ?? choice?.message;
        append(part?.content || part?.refusal);
        if (choice?.finish_reason === "error") throw new Error();
        if (choice?.finish_reason || choice?.message) completed = true;
        if (choice?.finish_reason === "length") usage.cut = true;
        mergeUsage(usage, event.usage);
        break;
      }
      case "responses": {
        const result = event.response ?? event;
        const incomplete = event.type === "response.incomplete" || result.status === "incomplete";
        const cut = incomplete && !result.error && !!text && result.incomplete_details?.reason === "max_output_tokens";
        if (cut) {
          completed = usage.cut = true;
          mergeUsage(usage, result.usage);
          break;
        }
        if (event.type === "response.failed" || incomplete || result.error || result.status === "failed") throw new Error();
        if (event.type === "response.output_text.delta" || event.type === "response.refusal.delta") {
          if (typeof event.delta === "string") append(event.delta);
        }
        if (event.type === "response.completed" || result.status === "completed") {
          completed = true;
          mergeUsage(usage, result.usage);
          if (!text) {
            for (const item of result.output ?? []) {
              if (item.type !== "message") continue;
              for (const part of item.content ?? []) append(part.text ?? part.refusal);
            }
          }
        }
        break;
      }
      case "messages": {
        if (event.type === "message_start") mergeUsage(usage, event.message?.usage);
        if (event.content_block?.type === "text") append(event.content_block.text);
        if (typeof event.delta === "object" && event.delta?.type === "text_delta") append(event.delta.text);
        if (event.type === "message") {
          for (const part of event.content ?? []) if (part.type === "text") append(part.text);
        }
        if (event.type === "message_stop" || event.type === "message") completed = true;
        if (event.stop_reason === "max_tokens" || (typeof event.delta === "object" && event.delta?.stop_reason === "max_tokens")) usage.cut = true;
        mergeUsage(usage, event.usage);
        break;
      }
      case "generate-content": {
        const candidate = event.candidates?.[0];
        if (event.promptFeedback?.blockReason) throw new Error();
        for (const part of candidate?.content?.parts ?? []) if (!part.thought) append(part.text);
        if (candidate?.finishReason) completed = true;
        if (candidate?.finishReason === "MAX_TOKENS") usage.cut = true;
        mergeUsage(usage, event.usageMetadata);
        break;
      }
    }
  };
  try {
    if (!response.ok || !response.body) throw new Error();
    if (response.headers.get("content-type")?.toLowerCase().includes("application/json")) {
      const json = await response.json();
      for (const item of Array.isArray(json) ? json : [json]) accept(item);
    } else {
      for await (const event of streamEvents(response.body)) {
        if (event === "done") {
          if (protocol === "chat-completions") completed = true;
          break;
        }
        accept(event);
        // Chat Completions can send a separate usage chunk after finish_reason.
        // Messages and Responses have explicit terminal events with no further data.
        if (completed && (protocol === "messages" || protocol === "responses")) break;
      }
    }
    if (!completed) throw new Error();
    return usage;
  } catch {
    // JSON syntax errors and provider error envelopes may contain private data.
    throw new Error("Invalid or interrupted provider response");
  }
}
