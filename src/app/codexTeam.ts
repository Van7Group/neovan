import { orchestrate, type Job, type Progress } from "./orchestrator.ts";
import { withCandidates, type Limits } from "./fallback.ts";
import type { Outcome } from "./providerStore";

export type Proposal = { path: string; find: string; replace: string };

function clean(value: unknown): string | undefined {
  if (typeof value !== "string") return;
  const path = value.replace(/\\/g, "/").replace(/^\.\//, "");
  if (!path || path.length > 200 || /[:*?<>|"\x00-\x1f]/.test(path) ||
      path.split("/").some(p => !p || p === "." || p === ".." || p.toLowerCase() === ".git")) return;
  return path;
}

// Proposals are data. Only exact replacements within the assigned paths are accepted.
export function readProposals(text: string, scope: string[]): { report: string; edits: Proposal[] } {
  if (text.length > 200_000) throw Error("Proposal too large");
  const start = text.indexOf("{"), end = text.lastIndexOf("}");
  if (start < 0 || end < start) throw Error("Invalid proposal");
  const data = JSON.parse(text.slice(start, end + 1));
  if (typeof data.report !== "string" || !Array.isArray(data.edits) || data.edits.length > 20) throw Error("Invalid proposal");
  const allowed = scope.map(clean).filter((p): p is string => !!p).map(p => p.toLowerCase());
  const edits: Proposal[] = data.edits.map((e: unknown) => {
    if (!e || typeof e !== "object") throw Error("Invalid edit");
    const row = e as Record<string, unknown>, path = clean(row.path);
    if (!path || !allowed.some(p => path.toLowerCase() === p || path.toLowerCase().startsWith(p + "/")) ||
        typeof row.find !== "string" || typeof row.replace !== "string" ||
        row.find.includes("\0") || row.replace.includes("\0") || row.replace.length > 120_000) throw Error("Invalid edit");
    return { path, find: row.find, replace: row.replace };
  });
  return { report: data.report.slice(0, 6000), edits };
}

export function applyReplacement(before: string | null, edit: Proposal): string {
  if (before === null) {
    if (edit.find) throw Error("File does not exist");
    return edit.replace;
  }
  if (!edit.find) throw Error("Existing file requires an exact match");
  const at = before.indexOf(edit.find);
  if (at < 0 || before.indexOf(edit.find, at + 1) >= 0) throw Error("Match must occur once");
  return before.slice(0, at) + edit.replace + before.slice(at + edit.find.length);
}

export function codexOrder(primary: string, profiles: string[], rotate: boolean, slot = 0): string[] {
  const all = [...new Set([primary, ...(rotate ? profiles : [])])].filter(Boolean);
  if (!all.length) return [];
  const offset = slot % all.length;
  return [...all.slice(offset), ...all.slice(0, offset)];
}

interface Options {
  request: string; historyContext: string; resume?: Job[]; profiles: string[]; limits: Limits;
  stopped: () => boolean; progress: (state: Progress) => void; display: (text: string) => void;
  nameOf?: (profile: string) => string;
  cancel: () => void; wait: (outcome: Outcome) => Promise<boolean>;
  call: (profile: string, prompt: string, inspect: boolean, slot: number, display: (text: string) => void) => Promise<Outcome>;
  apply: (edits: Proposal[]) => Promise<boolean>;
}

export async function runCodexTeam(o: Options): Promise<Outcome> {
  const ask = async (prompt: string, inspect: boolean, slot: number, display: (text: string) => void, route?: (profile: string) => void) => {
    let text = "", partial = "";
    const order = o.profiles.length ? [...o.profiles.slice(slot % o.profiles.length), ...o.profiles.slice(0, slot % o.profiles.length)] : [];
    const outcome = await withCandidates(order.map(id => ({ key: id, label: id, value: id })), o.limits, o.stopped,
      async (profile, retry) => {
        route?.(profile);
        if (retry) partial = text;
        text = "";
        const extra = retry ? "\nAn earlier attempt may have changed files. Inspect current state before continuing.\n" + partial.slice(-12000) : "";
        const result = await o.call(profile, o.historyContext + prompt + extra, inspect, slot, value => { text = value; display(value); });
        // Never replay a turn that may already have performed work.
        if (typeof result === "object" && result.partial) { o.limits.set(profile, result.until); return "cutReply"; }
        return result;
      });
    return { outcome, text };
  };
  return orchestrate({ request: o.request, resume: o.resume, maxRounds: 24, wait: o.wait, stopped: o.stopped,
    progress: o.progress, cancel: o.cancel,
    plan: prompt => ask(prompt, true, 0, () => {}),
    work: async (slot, job, update) => {
      const prompt = job.kind === "edit"
        ? 'Inspect the project without changing files. Return JSON only: {"report":"summary","edits":[{"path":"relative/path","find":"unique exact existing text","replace":"replacement"}]}. For a new file use an empty find and put the full content in replace. Only these paths may be edited: ' + JSON.stringify(job.files) + "\nTask: " + job.task
        : "Read and search only. No edits or commands. Report evidence for: " + job.task;
      const result = await ask(prompt, true, slot, text => update({ log: text.slice(-8000) }),
        profile => update({ model: o.nameOf?.(profile) ?? "Codex" }));
      if (result.outcome !== "ok" || job.kind !== "edit") return result;
      try {
        const proposal = readProposals(result.text, job.files);
        if (o.stopped() || !await o.apply(proposal.edits)) return { outcome: "toolDenied", text: "Changes were not applied." };
        return { outcome: "ok", text: proposal.report || "Proposed changes applied." };
      } catch { return { outcome: "localError", text: "Invalid or stale edit proposal." }; }
    },
    review: async prompt => (await ask(prompt, false, 0, o.display)).outcome,
  });
}
