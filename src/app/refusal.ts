import type { Outcome } from "./providerStore";

// A provider turned the request down before the model wrote or did anything. The reason is
// a word of our own, the text of the server may hold private data and is never kept.
export type RefusalReason = "parameter" | "model" | "credit" | "length";
const REASONS = ["parameter", "model", "credit", "length"];

// The same rules as `reason` in opencode.rs.
export function refusalReason(status: number, text: string): RefusalReason | undefined {
  const said = text.toLowerCase();
  const has = (...words: string[]) => words.some(word => said.includes(word));
  if (status === 402 || has("insufficient", "credit balance", "billing")) return "credit";
  if (status === 413 || has("context length", "context window", "context_length", "too many tokens", "prompt is too long", "too large")) return "length";
  if (status === 404 || (has("model") && has("not found", "not exist", "decommissioned", "no longer available", "not a valid model"))) return "model";
  if (has("not supported", "unsupported", "not support", "unknown parameter", "unrecognized", "invalid parameter")) return "parameter";
}

export const refused = (status: number, reason?: string): `refused:${string}` =>
  `refused:${status}${reason && REASONS.includes(reason) ? ":" + reason : ""}`;

export const isRefused = (outcome: unknown): outcome is `refused:${string}` =>
  typeof outcome === "string" && outcome.startsWith("refused:");

export function readRefusal(outcome: Outcome): { status: number; reason?: RefusalReason } | undefined {
  if (typeof outcome === "number") return { status: outcome, reason: undefined };
  const found = isRefused(outcome) && /^refused:(\d{3})(?::([a-z]+))?$/.exec(outcome);
  return found ? { status: Number(found[1]), reason: found[2] as RefusalReason | undefined } : undefined;
}
