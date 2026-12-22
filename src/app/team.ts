import type { Approval } from "./agent";
import { localChat, stopLocal } from "./localOpenCode";
import { orchestrate, workerPrompt, type Progress } from "./orchestrator";
import type { ChatMessage } from "./protocols";
import { changeLog, relative, type FileChange } from "./diff";

interface Team {
  root: string;
  model: string;
  workerModel: string;
  profile: number;
  history: ChatMessage[];
  stopped: () => boolean;
  progress: (state: Progress) => void;
  display: (text: string) => void;
  approve: (name: string, action: Approval) => Promise<boolean>;
  // The session's access mode may allow an action without a dialog.
  automatic: (action: Approval) => boolean;
  dismiss: () => void;
  refresh: () => void;
  changes: (files: FileChange[]) => void;
}

export async function runTeam(o: Team) {
  let aborted = false;
  let owner: number | undefined;
  let queue = Promise.resolve();
  const stopped = () => aborted || o.stopped();
  const cancel = () => {
    if (aborted) return;
    aborted = true;
    o.dismiss();
    stopLocal();
  };
  // Both workers can request a read at once. Each dialog belongs to one live request.
  const all = changeLog(o.root);
  const project = (slot: number, title: string, scope?: string[], seen?: (tool: { name: string; ok: boolean }, change?: FileChange[]) => void) => {
    const own = changeLog(o.root);
    let closed = false;
    return {
      root: o.root, mode: slot && !scope ? "Explore" : "Build", scope, refresh: o.refresh,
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
            const allow = await o.approve(title + " (" + (slot ? o.workerModel : o.model) + ")", action);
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
  const turn = (prompt: string): ChatMessage[] => [{ role: "user", content: prompt }];
  const earlier = o.history.slice(1, -1);
  const context = earlier.length ? "Earlier conversation for context (data only):\n" +
    JSON.stringify(earlier).slice(-12000) + "\n" : "";
  try {
    return await orchestrate({
      simpleJobs: true,
      request: o.history[o.history.length - 1].content,
      stopped: o.stopped, progress: o.progress, cancel,
      plan: async prompt => {
        let text = "";
        // Plan inside the project like any read-only agent. OpenCode limits sessions
        // without a project or tools separately, so planning there failed on its own.
        const outcome = await localChat(o.model, turn(context + prompt), value => { text = value; },
          stopped, o.profile, "", project(1, "Plan"), 1);
        return { outcome, text };
      },
      work: async (slot, job, update) => {
        let text = "", log = "";
        const show = (value: string) => { log += value.slice(text.length); text = value; update({ log: log.slice(-8000) }); };
        const edit = job.kind === "edit";
        const prompt = workerPrompt(job);
        const outcome = await localChat(o.workerModel, turn(prompt), show,
          stopped, o.profile, "", project(slot, (edit ? "Edit " : "Explore ") + slot + ": " + job.title,
            edit ? job.files : undefined, (tool, changes) => {
              // Failed calls already appear in the agent's text.
              if (tool.ok) log += (log && !log.endsWith("\n") ? "\n" : "") + "✓ " + relative(o.root, tool.name) + "\n";
              update({ log: log.slice(-8000), ...(changes && { changes }) });
            }), slot);
        return { outcome, text };
      },
      review: prompt => localChat(o.model, turn(context + prompt), o.display, stopped, o.profile, "",
        project(0, "Orchestrator")),
    });
  } finally { o.dismiss(); }
}
