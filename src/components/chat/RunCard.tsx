import { memo } from "react";
import { Check, Circle, LoaderCircle, PencilLine, Play, Search, X } from "lucide-react";
import type { TeamRun } from "../../app/sessions";
import { useLang } from "../../app/i18n";
import { Counts } from "./Changes";

export function useRunLabels() {
  const { t } = useLang();
  return { interrupted: t("runInterrupted"), planning: t("runPlanning"), exploring: t("runWorking"), reviewing: t("runReviewing"),
    done: t("runDone"), failed: t("runFailed"), cancelled: t("runStopped"), running: t("runRunning"), queued: t("runQueued") };
}

export function JobIcon({ status }: { status: string }) {
  const labels: Record<string, string> = useRunLabels();
  const Icon = status === "done" ? Check : status === "running" ? LoaderCircle : status === "queued" ? Circle : X;
  return <Icon size={14} className="job-icon" data-status={status} role="img" aria-label={labels[status]} />;
}

// The whole run at a glance: plan, parallel agents, final check. Every agent opens its own chat.
export const RunCard = memo(function RunCard({ run, onOpen, onResume }: {
  run: TeamRun; onOpen: (run: string, index: number) => void; onResume?: (run: string) => void;
}) {
  const { t } = useLang();
  const labels = useRunLabels();
  const order = ["planning", "exploring", "reviewing", "done"];
  const live = order.indexOf(run.phase);
  // A stopped run keeps the steps it finished.
  const reached = live >= 0 ? live : !run.jobs.length ? 0 : run.jobs.every(j => j.status === "done" || j.status === "failed") ? 2 : 1;
  const state = (step: number) => reached > step ? "done" : live < 0 ? "failed" : "running";
  const models = new Set(run.jobs.flatMap(j => j.model ? [j.model] : []));
  const unfinished = live < 0 && run.jobs.length > 0;
  const done = run.jobs.filter(j => j.status === "done").length;
  return <section className="run-card" aria-label="Orchestrator">
    <ol className="run-steps">
      {[t("stepPlan"), t("agentsLabel"), t("stepCheck")].map((name, step) =>
        <li key={name} data-state={step > reached ? "queued" : state(step)}>
          <JobIcon status={step > reached ? "queued" : state(step)} />{name}{step === 1 && run.jobs.length > 0 && <small>{done}/{run.jobs.length}</small>}
        </li>)}
    </ol>
    {run.phase === "interrupted" && <p role="status">{t("runInterruptedNote")}</p>}
    {run.jobs.length > 0 && <div className="run-jobs">{run.jobs.map((job, index) => {
      const Kind = job.kind === "edit" ? PencilLine : Search;
      const step = job.status === "running" ? job.log?.trimEnd().split("\n").pop()?.replace(/^[✓✗] /, "") : undefined;
      return <button key={index} type="button" data-status={job.status} title={job.model} onClick={() => onOpen(run.id, index)}>
        <span><JobIcon status={job.status} />{job.title}</span>
        <small><Kind size={12} /><span>{step || job.files.join(", ") || labels[job.status]}</span>{job.changes && <Counts changes={job.changes} />}</small>
      </button>;
    })}</div>}
    {models.size > 1 && <p>{t("modelSwitched", { count: models.size })}</p>}
    {unfinished && onResume && <button type="button" className="set-btn primary run-resume" onClick={() => onResume(run.id)}>
      <Play size={13} />{t("resumeRun")}</button>}
  </section>;
});
