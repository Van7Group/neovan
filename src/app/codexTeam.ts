import { findObject, orchestrate, type Job, type Progress } from "./orchestrator.ts";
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
  const data = findObject<{ report: string; edits: unknown[] }>(text, value => typeof value?.report === "string" && Array.isArray(value.edits));
  if (data.edits.length > 20) throw Error("Invalid proposal");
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
  // Models write plain line ends, whatever the file has.
  const windows = before.includes("\r\n");
  const fit = (text: string) => text.replace(/\r?\n/g, windows ? "\r\n" : "\n");
  const find = before.includes(edit.find) ? edit.find : fit(edit.find);
  const at = before.indexOf(find);
  if (at < 0 || before.indexOf(find, at + 1) >= 0) throw Error("Match must occur once");
  return before.slice(0, at) + fit(edit.replace) + before.slice(at + find.length);
}

export type Edited = { path: string; before: string | null; after: string };
interface Hands {
  read: (path: string) => Promise<string | null>;
  allow: (file: Edited) => Promise<boolean>;
  write: (file: Edited) => Promise<void>;
}
// Every edit is checked and allowed before the first file is written. Says what is on the disk if that is not all.
export async function applyProposals(edits: Proposal[], hands: Hands): Promise<{ ok: boolean; note: string }> {
  const files = new Map<string, Edited>();
  const none = "None of the proposed edits were applied";
  try {
    for (const edit of edits) {
      const key = edit.path.toLowerCase(), old = files.get(key);
      const before = old ? old.before : await hands.read(edit.path);
      files.set(key, { path: old?.path ?? edit.path, before, after: applyReplacement(old ? old.after : before, edit) });
    }
  } catch (error) { return { ok: false, note: none + ": " + (error instanceof Error ? error.message : String(error)) + "." }; }
  const all = [...files.values()].filter(file => file.before !== file.after);
  for (const file of all) if (!await hands.allow(file)) return { ok: false, note: none + ": the user did not allow " + file.path + "." };
  const done: string[] = [];
  for (const file of all) {
    try { await hands.write(file); done.push(file.path); }
    catch { return { ok: false, note: "Applied: " + (done.join(", ") || "nothing") + ". Not applied: " + all.slice(done.length).map(f => f.path).join(", ") + "." }; }
  }
  return { ok: true, note: "" };
}

export function codexOrder(primary: string, profiles: string[], rotate: boolean, slot = 0): string[] {
  const all = [...new Set([primary, ...(rotate ? profiles : [])])].filter(Boolean);
  if (!all.length) return [];
  const offset = slot % all.length;
  return [...all.slice(offset), ...all.slice(0, offset)];
}

// Which connected profiles are signed in. A "yes" holds until a turn says otherwise, a "no" for a minute.
export function signedIn(check: (profile: string) => Promise<boolean>, now = Date.now) {
  const known = new Map<string, { at: number; yes: Promise<boolean> }>();
  const ask = async (id: string) => {
    const old = known.get(id);
    if (old && (await old.yes || now() - old.at < 60_000)) return old.yes;
    const yes = check(id).catch(() => false);
    known.set(id, { at: now(), yes });
    return yes;
  };
  return {
    ask, forget: (id: string) => { known.delete(id); },
    // The chosen profile is always tried. Each check starts a program, so they go one after another.
    async filter(ids: string[], chosen: string) {
      const ready: string[] = [];
      for (const id of ids) if (id === chosen || await ask(id)) ready.push(id);
      return ready;
    },
  };
}

interface Options {
  request: string; historyContext: string; resume?: Job[]; profiles: string[]; limits: Limits;
  stopped: () => boolean; progress: (state: Progress) => void; display: (text: string) => void;
  nameOf?: (profile: string) => string;
  cancel: () => void; wait: (outcome: Outcome) => Promise<boolean>;
  call: (profile: string, prompt: string, inspect: boolean, slot: number, display: (text: string) => void) => Promise<Outcome>;
  apply: (edits: Proposal[]) => Promise<{ ok: boolean; note: string }>;
}

export async function runCodexTeam(o: Options): Promise<Outcome> {
  // What a turn that may change files had written when a limit cut it off.
  let left: string | undefined;
  const ask = async (prompt: string, inspect: boolean, slot: number, display: (text: string) => void, route?: (profile: string) => void) => {
    let text = "", partial = "";
    const order = o.profiles.length ? [...o.profiles.slice(slot % o.profiles.length), ...o.profiles.slice(0, slot % o.profiles.length)] : [];
    let cut: Outcome | undefined;
    const outcome = await withCandidates(order.map(id => ({ key: id, label: id, value: id })), o.limits, o.stopped,
      async (profile, retry) => {
        route?.(profile);
        if (retry) partial = text;
        text = "";
        const before = inspect ? partial : left ?? partial;
        const extra = retry || (!inspect && left !== undefined)
          ? "\nAn earlier attempt may have changed files. Inspect current state before continuing.\n" + before.slice(-12000) : "";
        const result = await o.call(profile, o.historyContext + prompt + extra, inspect, slot, value => { text = value; display(value); });
        // Another profile does not take over a turn that may already have performed work. The run waits for the reset,
        // and the lead then looks at the current state first.
        if (typeof result === "object" && result.partial) { o.limits.set(profile, result.until); cut = result; left = text; return "cutReply"; }
        return result;
      });
    return { outcome: cut ?? outcome, text };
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
      let proposal: ReturnType<typeof readProposals>;
      try { proposal = readProposals(result.text, job.files); }
      catch { return { outcome: "localError", text: "", note: "Its proposed edits could not be read, no file was changed." }; }
      if (o.stopped()) return { outcome: "cancelled", text: "" };
      const { ok, note } = await o.apply(proposal.edits);
      return ok ? { outcome: "ok", text: proposal.report || "Proposed changes applied." } : { outcome: "toolDenied", text: "", note };
    },
    review: async prompt => (await ask(prompt, false, 0, o.display)).outcome,
  });
}
