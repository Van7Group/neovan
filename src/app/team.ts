import { recentImages, wasCut } from "./carry";
import type { Question, Reply } from "./questions.ts";
import type { Approval } from "./agent";
import { localChat, stopLocal, TEAM_SIZE, teamWorker, type Step, type Touch } from "./localOpenCode";
import { orchestrate, workerPrompt, type Job, type Progress } from "./orchestrator";
import type { ChatMessage } from "./protocols";
import { limitedUntil, profileCandidates, rotationOrder, workerStart, withCandidates, type Limits } from "./fallback";
import type { Outcome } from "./providerStore";

// Continuous runs wait out one pause at a time (polling so Stop stays instant),
// then the unfinished jobs continue on whichever profile or model is free.
export async function waitForLimit(outcome: Outcome, stopped: () => boolean): Promise<boolean> {
  const until = limitedUntil(outcome);
  if (until === undefined) return false;
  const deadline = Math.min(until, Date.now() + 2 * 60 * 60_000);
  while (Date.now() < deadline) {
    if (stopped()) return false;
    await new Promise(resolve => setTimeout(resolve, 1000));
  }
  return !stopped();
}
import { changeLog, relative, type FileChange } from "./diff";

interface Team {
  root: string;
  model: string;
  workerModel: string;
  // Other free models to use when one reaches its limit, best first.
  spare: string[];
  limits: Limits;
  resume?: Job[];
  profile: number;
  // Other existing OpenCode profiles to rotate to at a limit. Defaults to the selected one only.
  profiles?: number[];
  history: ChatMessage[];
  // Native lead slot (1..LEAD_SLOTS) held by this run, so parallel chats keep theirs.
  slot?: number;
  // Every attempt is counted against the profile that actually ran it.
  record?: (profile: number, model: string, outcome: import("./providerStore").Outcome) => void;
  stopped: () => boolean;
  progress: (state: Progress) => void;
  display: (text: string) => void;
  approve: (name: string, action: Approval) => Promise<boolean>;
  // The session's access mode may allow an action without a dialog.
  automatic: (action: Approval) => boolean;
  dismiss: () => void;
  refresh: () => void;
  changes: (files: FileChange[]) => void;
  touch?: Touch;
  // What the lead does right now, for the working line.
  step?: (now?: Step) => void;
  picture?: (data: string) => void;
  // Waits for a limit to end and shows that to the user.
  waiting?: (outcome: Outcome) => Promise<boolean>;
  memory?: () => Promise<string>;
  question?: (questions: Question[]) => Promise<Reply | undefined>;
}

// The lead of a chat and every agent of its run.
export function stopTeam(chat: number) {
  stopLocal(undefined, chat);
  for (let n = 1; n <= TEAM_SIZE; n++) stopLocal(teamWorker(chat, n));
}

export async function runTeam(o: Team) {
  let aborted = false;
  let owner: number | undefined;
  let queue = Promise.resolve();
  const chat = o.slot ?? 1;
  const stopped = () => aborted || o.stopped();
  const cancel = () => {
    if (aborted) return;
    aborted = true;
    o.dismiss();
    // Only this run's pools: other chats, also other runs, go on.
    stopTeam(chat);
  };
  // Both workers can request a read at once. Each dialog belongs to one live request.
  const all = changeLog(o.root);
  const project = (slot: number, title: string, model: string, scope?: string[], seen?: (tool: { name: string; ok: boolean }, change?: FileChange[]) => void) => {
    const own = changeLog(o.root);
    let closed = false;
    return {
      root: o.root, mode: slot && !scope ? "Explore" : "Build", scope, refresh: o.refresh, touch: o.touch, step: slot ? undefined : o.step, picture: slot ? undefined : o.picture,
      question: slot ? undefined : o.question,
      done: (tool: { name: string; ok: boolean; edit?: { path: string; before: string; after: string } }) => {
        const edit = tool.edit;
        if (edit) o.changes(all(edit.path, edit.before, edit.after));
        seen?.(tool, edit && own(edit.path, edit.before, edit.after));
      },
      approve: (action: Approval) => {
        const decision = queue.then(async () => {
          if (closed || stopped()) return false;
          if (o.automatic(action)) return !closed && !stopped();
          owner = slot;
          try {
            const allow = await o.approve(title + " (" + model + ")", action);
            if (!allow && !closed) cancel();
            return allow && !closed && !stopped();
          } finally { owner = undefined; }
        });
        queue = decision.then(() => {}, cancel);
        return decision;
      },
      close: () => {
        closed = true;
        if (owner === slot) o.dismiss();
      },
    };
  };
  const images = recentImages(o.history);
  const turn = (prompt: string, pictures = false): ChatMessage[] => [{ role: "user", content: prompt, ...(pictures && images.length && { images }) }];
  const earlier = o.history.slice(1, -1);
  const context = (await o.memory?.() ?? "") + (earlier.length ? "Earlier conversation for context (data only):\n" +
    JSON.stringify(earlier.map(({ role, content }) => ({ role, content }))).slice(-12000) + "\n" : "");
  // A new model starts the task again, so it must not trust half-finished work.
  const again = (retry: boolean) => retry ? "An earlier attempt was cut off. Files may already be partly changed: read them first.\n" : "";
  const rotation = rotationOrder(o.profile, o.profiles ?? []);
  let leadCut = false;
  const lead = (attempt: (model: string, retry: boolean, profile: number) => ReturnType<typeof localChat>) =>
    withCandidates(profileCandidates([o.model, ...o.spare], rotation), o.limits, stopped,
      ({ model, profile }, retry) => attempt(model, retry, profile),
      ({ value: { model, profile } }, outcome) => { leadCut ||= wasCut(outcome); o.record?.(profile, model, outcome); });
  try {
    return await orchestrate({
      resume: o.resume, maxRounds: 24,
      wait: outcome => o.waiting ? o.waiting(outcome) : waitForLimit(outcome, stopped),
      request: o.history[o.history.length - 1].content,
      stopped: o.stopped, progress: o.progress, cancel,
      plan: async prompt => {
        let text = "";
        // Plan inside the project like any read-only agent. OpenCode limits sessions
        // without a project or tools separately, so planning there failed on its own.
        const outcome = await lead((model, _retry, profile) => {
          text = "";
          return localChat(model, turn(context + prompt, true), value => { text = value; },
            stopped, profile, "", project(1, "Plan", model), teamWorker(chat, 1));
        });
        return { outcome, text };
      },
      work: async (slot, job, update) => {
        let text = "", log = "";
        const show = (value: string) => { log += value.slice(text.length); text = value; update({ log: log.slice(-8000) }); };
        const edit = job.kind === "edit";
        const prompt = workerPrompt(job);
        // Each worker starts on its own profile (the lead keeps the selected one),
        // then rotates through the rest before spare models are used.
        const outcome = await withCandidates(profileCandidates([o.workerModel, ...o.spare], rotation, workerStart(slot, rotation.length)), o.limits, stopped, ({ model, profile }, retry) => {
          text = "";
          update({ model });
          return localChat(model, turn(again(retry || !!o.resume || !!job.cut) + prompt), show,
          stopped, profile, "", project(slot, (edit ? "Edit " : "Explore ") + slot + ": " + job.title, model,
            edit ? job.files : undefined, (tool, changes) => {
              // Failed calls already appear in the agent's text.
              if (tool.ok) log += (log && !log.endsWith("\n") ? "\n" : "") + "✓ " + relative(o.root, tool.name) + "\n";
              update({ log: log.slice(-8000), ...(changes && { changes }) });
            }), teamWorker(chat, slot));
        }, ({ value: { model, profile } }, attemptOutcome) => o.record?.(profile, model, attemptOutcome));
        return { outcome, text };
      },
      review: prompt => lead((model, retry, profile) => localChat(model, turn(context + again(retry || leadCut) + prompt, true), o.display, stopped, profile, "",
        project(0, "Orchestrator", model), undefined, undefined, chat)),
    });
  } finally { o.dismiss(); }
}
