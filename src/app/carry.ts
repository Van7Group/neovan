import type { ChatMessage, ImagePart } from "./protocols.ts";
import type { Step } from "./localOpenCode.ts";
import type { Outcome } from "./providerStore.ts";

// The model stopped after it had already written or done something.
export const wasCut = (outcome: Outcome) => outcome === "stalled" || (typeof outcome === "object" && !!outcome.partial);

const KEPT = 12_000;
const goOn = (kept: string) => "\n\n[An earlier attempt at this request was cut off. What it already wrote and did:\n" +
  (kept.slice(-KEPT) || "(nothing was written)") +
  "\n\nFiles may already be changed and a command may have run. Check the current state first, do not repeat finished work, " +
  "and continue from there. Do not repeat the text above.]";

// Runs the attempts of one request. After a cut the next one gets the work done so far
// and adds to the reply instead of starting it again.
export function carrier(history: ChatMessage[], display: (text: string) => void) {
  let kept = "", cut = false;
  return async (run: (history: ChatMessage[], onText: (text: string) => void) => Promise<Outcome>): Promise<Outcome> => {
    const before = kept;
    let shown = before;
    const last = history[history.length - 1];
    const outcome = await run(cut ? [...history.slice(0, -1), { ...last, content: last.content + goOn(before) }] : history, text => {
      shown = before + (before && text ? "\n\n" : "") + text;
      display(shown);
    });
    if (wasCut(outcome)) { cut = true; kept = shown; }
    return outcome;
  };
}

// The native side takes up to four pictures with one message.
export const recentImages = (turns: ChatMessage[]): ImagePart[] => turns.flatMap(turn => turn.images ?? []).slice(-4);

export const limitStep = (until: number, lang: string): Step =>
  ({ kind: "limit", text: new Date(until).toLocaleTimeString(lang, { hour: "2-digit", minute: "2-digit" }) });
