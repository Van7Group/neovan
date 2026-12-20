import { Check, Circle, LoaderCircle, X } from "lucide-react";
import type { Progress } from "./orchestrator";
import { useLang } from "./i18n";

export function TeamPanel({ state }: { state: Progress }) {
  const ru = useLang().lang === "ru";
  const labels = ru ? {
    planning: "Составляю план", exploring: "Работа агентов", reviewing: "Проверка и выполнение",
    edit: "правки", explore: "чтение", done: "Готово", failed: "Ошибка", cancelled: "Остановлено", running: "В работе", queued: "В очереди",
  } : {
    planning: "Planning", exploring: "Agents working", reviewing: "Review and execution",
    edit: "edits", explore: "read-only", done: "Done", failed: "Failed", cancelled: "Stopped", running: "Running", queued: "Queued",
  };
  return <section className="team-panel" aria-label="Orchestrator">
    <header><strong>Orchestrator</strong><span aria-live="polite">{labels[state.phase]}</span></header>
    {state.jobs.map((job, index) => {
      const Icon = job.status === "done" ? Check : job.status === "running" ? LoaderCircle :
        job.status === "queued" ? Circle : X;
      return <details key={index} data-status={job.status}>
        <summary><Icon size={14} /><span>{job.title}<small>{labels[job.kind]}, {labels[job.status]}</small></span></summary>
        <p>{job.task}</p>
        {job.files.length > 0 && <p><small>{job.files.join(", ")}</small></p>}
        {job.report && <pre>{job.report}</pre>}
      </details>;
    })}
  </section>;
}
