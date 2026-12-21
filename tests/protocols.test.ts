import assert from "node:assert/strict";
import test from "node:test";
import { buildRequest, readReply, type ChatMessage, type Protocol } from "../src/app/protocols.ts";

const history: ChatMessage[] = [
  { role: "system", content: "Stay concise" },
  { role: "user", content: "Hi" },
  { role: "assistant", content: "Hello" },
  { role: "user", content: "More" },
];

test("builds protocol-specific paths and request bodies without changing the conversation", () => {
  const chat = buildRequest("chat-completions", "sample", history);
  assert.equal(chat.path, "/chat/completions");
  assert.deepEqual(chat.body, {
    model: "sample", messages: history, stream: true, stream_options: { include_usage: true },
  });
  const responses = buildRequest("responses", "sample", history);
  assert.equal(responses.path, "/responses");
  assert.deepEqual(responses.body, {
    model: "sample", instructions: history[0].content, input: history.slice(1), stream: true, store: false,
  });
  const messages = buildRequest("messages", "sample", history, 2048);
  assert.equal(messages.path, "/messages");
  assert.deepEqual(messages.body, {
    model: "sample", system: history[0].content, messages: history.slice(1), stream: true, max_tokens: 2048,
  });
  const gemini = buildRequest("generate-content", "a/b?#", history);
  assert.equal(gemini.path, "/models/a%2Fb%3F%23:streamGenerateContent?alt=sse");
  assert.deepEqual(gemini.body, {
    systemInstruction: { parts: [{ text: "Stay concise" }] },
    contents: [
      { role: "user", parts: [{ text: "Hi" }] },
      { role: "model", parts: [{ text: "Hello" }] },
      { role: "user", parts: [{ text: "More" }] },
    ],
  });
  assert.equal(history.length, 4);
});

// Force UTF-8 and CRLF boundaries to fall between network packets.
function sse(...events: unknown[]) {
  const data = events.map((event) => typeof event === "string" ? event : "data: " + JSON.stringify(event));
  const bytes = new TextEncoder().encode(data.join("\r\n\r\n"));
  let i = 0;
  return new Response(new ReadableStream<Uint8Array>({
    pull(controller) {
      if (i === bytes.length) controller.close();
      else controller.enqueue(bytes.subarray(i, i + 1));
      i++;
    },
  }), { headers: { "Content-Type": "text/event-stream" } });
}

test("Chat Completions waits for the final usage chunk even after a stop reason", async () => {
  const texts: string[] = [];
  const result = await readReply("chat-completions", sse(
    ": keep-alive",
    { choices: [{ delta: { content: "При" } }] },
    { choices: [{ delta: { content: "вет" }, finish_reason: "stop" }] },
    { choices: [], usage: { prompt_tokens: 3, completion_tokens: 5, cost: 0.001 } },
    "data: [DONE]",
  ), (text) => texts.push(text));
  assert.deepEqual(texts, ["При", "Привет"]);
  assert.deepEqual(result, { input: 3, output: 5 });
});

test("Responses handles multiline events, ignores reasoning and avoids duplicating final text", async () => {
  const texts: string[] = [];
  const result = await readReply("responses", sse(
    { type: "response.reasoning_text.delta", delta: "hidden" },
    'event: response.output_text.delta\r\ndata: {"type":"response.output_text.delta",\r\ndata:"delta":"Hello"}',
    { type: "response.completed", response: {
      output: [{ type: "message", content: [{ type: "output_text", text: "Hello" }] }],
      usage: { input_tokens: 40, output_tokens: 8, cost: 0, opencode: { allowance: 0.032, list_cost: 0.041 } },
    } },
  ), (text) => texts.push(text));
  assert.deepEqual(texts, ["Hello"]);
  assert.deepEqual(result, { input: 40, output: 8 });
});

test("Messages merges cumulative usage without adding the same tokens twice", async () => {
  const texts: string[] = [];
  const result = await readReply("messages", sse(
    { type: "message_start", message: { usage: { input_tokens: 6, output_tokens: 1 } } },
    { type: "content_block_delta", delta: { type: "thinking_delta", thinking: "hidden" } },
    { type: "content_block_delta", delta: { type: "text_delta", text: "Yes" } },
    { type: "message_delta", usage: { output_tokens: 4, cost: 0.01 } },
    { type: "message_stop" },
  ), (text) => texts.push(text));
  assert.deepEqual(texts, ["Yes"]);
  assert.deepEqual(result, { input: 6, output: 4 });
});

test("Gemini reads visible parts and takes OpenCode billed tokens in preference to raw usage", async () => {
  const texts: string[] = [];
  const result = await readReply("generate-content", sse(
    { candidates: [{ content: { parts: [{ text: "hidden", thought: true }, { text: "One" }] } }] },
    { candidates: [{ finishReason: "STOP", content: { parts: [{ text: "!" }] } }], usageMetadata: {
      promptTokenCount: 20, candidatesTokenCount: 3, cost: 0,
      opencode: { tokens: { input: 9, output: 8 }, allowance: 0.008 },
    } },
  ), (text) => texts.push(text));
  assert.deepEqual(texts, ["One", "One!"]);
  assert.deepEqual(result, { input: 9, output: 8 });
});

test("JSON replies support native usage and keep missing data unknown", async () => {
  const results: string[] = [];
  const show = (text: string) => results.push(text);
  const usage = await readReply("generate-content", Response.json([{
    candidates: [{ finishReason: "STOP", content: { parts: [{ text: "A" }] } }],
    usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 1, thoughtsTokenCount: 6 },
  }]), show);
  assert.deepEqual(usage, { input: 10, output: 7 });
  assert.deepEqual(await readReply("responses", Response.json({
    status: "completed", output: [{ type: "message", content: [{ type: "output_text", text: "B" }] }],
  }), show), {});
  assert.deepEqual(await readReply("messages", Response.json({
    type: "message", content: [{ type: "text", text: "C" }],
  }), show), {});
  assert.deepEqual(await readReply("chat-completions", Response.json({
    choices: [{ message: { content: "D" } }], usage: { cost: -1, opencode: { allowance: null } },
  }), show), {});
  assert.deepEqual(results, ["A", "B", "C", "D"]);
});

test("truncation, bad JSON and provider errors reject without echoing response details", async () => {
  const cases: [Protocol, Response][] = [
    ["chat-completions", sse({ choices: [{ delta: { content: "Partial" } }] })],
    ["chat-completions", sse("data: {private")],
    ["responses", sse({ type: "response.failed", response: { error: { message: "private" } } })],
    ["responses", sse({ type: "response.incomplete" })],
    ["messages", sse({ type: "error", error: { message: "private" } })],
    ["messages", sse({ type: "message_start" })],
    ["generate-content", sse({ error: { message: "private" } })],
    ["generate-content", sse({ candidates: [{ content: { parts: [{ text: "Partial" }] } }] })],
  ];
  for (const [protocol, response] of cases) {
    await assert.rejects(readReply(protocol, response, () => {}), {
      message: "Invalid or interrupted provider response",
    });
  }
});

test("an explicit terminal event releases a still-open stream", async () => {
  let cancelled = false;
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(new TextEncoder().encode('data: {"type":"message_stop"}\n\n'));
    },
    cancel() { cancelled = true; },
  });
  assert.deepEqual(await readReply("messages", new Response(stream), () => {}), {});
  assert.equal(cancelled, true);
  assert.equal(stream.locked, false);
});

test("reasoning effort is sent only through the intended protocol parameter", () => {
  const direct = buildRequest("chat-completions", "model", history, undefined, "minimal").body as {reasoning?: {effort:string}; reasoning_effort?: string};
  const gateway = buildRequest("chat-completions", "model", history, undefined, "xhigh", true).body as {reasoning?: {effort:string}; reasoning_effort?: string};
  const response = buildRequest("responses", "model", history, undefined, "none").body as {reasoning?: {effort:string}; reasoning_effort?: string};
  assert.equal(direct.reasoning_effort,"minimal");
  assert.equal(direct.reasoning,undefined);
  assert.equal(gateway.reasoning_effort,undefined);
  assert.deepEqual(gateway.reasoning,{effort:"xhigh"});
  assert.deepEqual(response.reasoning,{effort:"none"});
});
