import { Check, Circle, LoaderCircle, X } from "lucide-react";
import { useState } from "react";
import type { TeamRun } from "./sessions";
import { useLang } from "./i18n";

export function TeamPanel({ runs }: { runs: TeamRun[] }) {
  const ru = useLang().lang === "ru";
  const [selected, setSelected] = useState(runs[0].id);
  const state = runs.find(run => run.id === selected) ?? runs[0];
  const locale = ru ? "ru-RU" : "en-GB";
  const date = new Intl.DateTimeFormat(locale, {
    month: "short", day: "numeric", hour: "2-digit", minute: "2-digit", second: "2-digit",
  });
  const labels = ru ? {
    interrupted: "Прервано", planning: "Составляю план", exploring: "Работа агентов", reviewing: "Проверка и выполнение",
    edit: "правки", explore: "чтение", done: "Готово", failed: "Ошибка", cancelled: "Остановлено", running: "В работе", queued: "В очереди",
  } : {
    interrupted: "Interrupted", planning: "Planning", exploring: "Agents working", reviewing: "Review and execution",
    edit: "edits", explore: "read-only", done: "Done", failed: "Failed", cancelled: "Stopped", running: "Running", queued: "Queued",
  };
  return <section className="team-panel" aria-label="Orchestrator">
    <header><strong>Orchestrator</strong><span aria-live="polite">{labels[state.phase]}</span></header>
    {runs.length > 1 && <select className="set-select" value={state.id}
      aria-label={ru ? "История запусков" : "Run history"} onChange={e => setSelected(e.target.value)}>
      {runs.map((run, i) => <option key={run.id} value={run.id} title={date.format(run.startedAt) + " · " + labels[run.phase]}>
        {i === 0 ? (ru ? "Последний" : "Latest") : "#" + (runs.length - i)} · {run.title}
      </option>)}
    </select>}
    <div className="team-meta">
      <small>{date.format(state.startedAt)}</small>
      {!!state.jobs.length && <small>{ru ? "Выполнено" : "Completed"} {state.jobs.filter(j => j.status === "done").length}/{state.jobs.length}</small>}
    </div>
    <div className="team-request">{state.title}</div>
    {state.phase === "interrupted" && <p role="status">{ru
      ? "Запуск прерван. Проверьте файлы перед повторным запуском."
      : "This run was interrupted. Check your files before trying again."}</p>}
    {state.jobs.map((job, index) => {
      const Icon = job.status === "done" ? Check : job.status === "running" ? LoaderCircle :
        job.status === "queued" ? Circle : X;
      return <details key={state.id + "-" + index} data-status={job.status}>
        <summary><Icon size={14} /><span>{job.title}<small>{labels[job.kind]}, {labels[job.status]}</small></span></summary>
        <p>{job.task}</p>
        {job.files.length > 0 && <p><small>{job.files.join(", ")}</small></p>}
        {job.report && <pre>{job.report}</pre>}
      </details>;
    })}
  </section>;
}
