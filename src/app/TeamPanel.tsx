import { Check, Circle, LoaderCircle, X } from "lucide-react";
import type { Progress } from "./orchestrator";
import { useLang } from "./i18n";

export function TeamPanel({ state }: { state: Progress }) {
  const ru = useLang().lang === "ru";
  const labels = ru ? {
    planning: "Составляю план", exploring: "Исследование", reviewing: "Проверка и выполнение",
    done: "Готово", failed: "Ошибка", cancelled: "Остановлено", running: "В работе", queued: "В очереди",
  } : {
    planning: "Planning", exploring: "Exploring", reviewing: "Review and execution",
    done: "Done", failed: "Failed", cancelled: "Stopped", running: "Running", queued: "Queued",
  };
  return <section className="team-panel" aria-label="Orchestrator">
    <header><strong>Orchestrator</strong><span aria-live="polite">{labels[state.phase]}</span></header>
    {state.jobs.map((job, index) => {
      const Icon = job.status === "done" ? Check : job.status === "running" ? LoaderCircle :
        job.status === "queued" ? Circle : X;
      return <details key={index} data-status={job.status}>
        <summary><Icon size={14} /><span>{job.title}<small>{labels[job.status]}</small></span></summary>
        <p>{job.task}</p>
        {job.report && <pre>{job.report}</pre>}
      </details>;
    })}
  </section>;
}
