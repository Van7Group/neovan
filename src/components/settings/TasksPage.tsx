import { useEffect, useRef, useState } from "react";
import { Trash2 } from "lucide-react";
import { useLang } from "../../app/i18n";
import { Confirm } from "../ui/Confirm";
import type { PermissionMode } from "../../app/access";
import { place } from "../../app/remote";
import { due, edited, INTERVALS, lateOnce, nextRun, pastOnce, type Task, validTask, type When } from "../../app/schedule";
import type { ProjectItem } from "../../types";

export interface TasksPageProps {
  tasks: Task[];
  projects: ProjectItem[];
  // Chats that are answering now.
  working: string[];
  // `form` marks a changed form, everything else is a switch in the list.
  onSave: (task: Task, form?: boolean) => void;
  onDelete: (id: string) => void;
  // Resolves to a problem to show.
  onRun: (task: Task) => Promise<string | undefined>;
  onOpen: (project: ProjectItem, sid: string) => void;
}

const two = (n: number) => String(n).padStart(2, "0");
// The value a datetime-local field expects, in local time.
const local = (at: number) => { const d = new Date(at); return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}T${two(d.getHours())}:${two(d.getMinutes())}`; };

export function TasksPage(props: TasksPageProps) {
  const { tasks, projects, working, onSave, onDelete, onRun, onOpen } = props;
  const { t, lang } = useLang();
  const [editing, setEditing] = useState<Task>();
  const [confirm, setConfirm] = useState("");
  // The form stands in place of the list. After it the focus goes to the button that makes a new task.
  const add = useRef<HTMLButtonElement>(null), left = useRef(false);
  const close = () => { left.current = true; setEditing(undefined); };
  useEffect(() => { if (!editing && left.current) { left.current = false; add.current?.focus(); } }, [editing]);
  const [problem, setProblem] = useState("");
  const [now, setNow] = useState(Date.now);
  useEffect(() => { const timer = setInterval(() => setNow(Date.now()), 10_000); return () => clearInterval(timer); }, []);
  const time = (at: number) => new Date(at).toLocaleString(lang, { weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
  const status = (task: Task) => {
    if (!projects.some(p => p.id === task.projectId)) return t("taskNoProject");
    if (task.runs[0]?.sid && working.includes(task.runs[0].sid)) return t("taskRunning");
    if (task.when.kind === "manual") return t("taskManual");
    const past = pastOnce(task, now);
    if (past) return t(past === "done" ? "taskPast" : "taskMissed");
    if (!task.on) return t("taskPaused");
    if (due(task, now) !== undefined) return t("taskWaiting");
    const next = nextRun(task, now);
    return next === undefined ? t("taskPast") : t("taskNext", { time: time(next) });
  };
  const create = () => { setProblem(""); setEditing({ id: crypto.randomUUID(), title: "", prompt: "", projectId: projects[0]?.id ?? "", access: "edits", on: true, when: { kind: "daily", time: "09:00" }, seen: 0, runs: [] }); };
  const run = async (task: Task) => setProblem(await onRun(task) ?? "");
  if (editing) return <TaskForm key={editing.id} task={editing} projects={projects} onCancel={close}
    onSave={task => { onSave(task, true); close(); }} />;
  return <>
    <h3>{t("tasksPage")}</h3>
    <p className="sub">{t("tasksSub")}</p>
    {tasks.length > 0 && <div className="set-group">{tasks.map(task => {
      const project = projects.find(p => p.id === task.projectId);
      const past = !!pastOnce(task, now), on = task.on && !past;
      return <div className="task" key={task.id}>
        <div className="set-row">
          <div className="info">
            <div className="name">{task.title}</div>
            <div className="desc" role="status">{status(task)}</div>
          </div>
          {confirm === task.id
            ? <Confirm label={t("delete")} onCancel={() => setConfirm("")} onConfirm={() => { onDelete(task.id); setConfirm(""); }} />
            : <>
            <button type="button" className="set-btn" disabled={!project} onClick={() => void run(task)}>{t("taskRun")}</button>
            <button type="button" className="set-btn" onClick={() => { setProblem(""); setEditing(task); }}>{t("taskEdit")}</button>
            {task.when.kind !== "manual" && <button type="button" aria-label={t("taskOn") + " " + task.title} aria-pressed={on} disabled={past}
              className={`switch${on ? " on" : ""}`} onClick={() => onSave({ ...task, on: !task.on, seen: Date.now() })} />}
            <button type="button" className="pv-icon" title={t("delete")} aria-label={t("delete") + " " + task.title} onClick={() => setConfirm(task.id)}><Trash2 size={15} /></button>
          </>}
        </div>
        {task.runs.length > 0 && <details className="task-runs">
          <summary>{t("taskRuns", { time: time(task.runs[0].at) })}</summary>
          {task.runs.slice(0, 20).map(item => {
            const home = item.sid ? projects.find(p => p.sessions.some(s => s.id === item.sid)) : undefined;
            return <div key={item.at + (item.sid ?? "")}>
              <span>{time(item.at)}</span>
              {item.problem ? <span role="status">{item.problem}</span>
                : home ? <button type="button" className="pv-link" onClick={() => onOpen(home, item.sid!)}>{t("taskOpen")}</button>
                : <span>{t("taskGone")}</span>}
            </div>;
          })}
        </details>}
      </div>;
    })}</div>}
    <button ref={add} type="button" className="set-btn mcp-add" disabled={!projects.length} onClick={create}>{t("taskNew")}</button>
    {problem && <p className="set-note" role="alert">{problem}</p>}
    {!projects.length && <p className="set-note">{t("taskNeedsProject")}</p>}
  </>;
}

function TaskForm({ task, projects, onSave, onCancel }: { task: Task; projects: ProjectItem[]; onSave: (task: Task) => void; onCancel: () => void }) {
  const { t, lang } = useLang();
  const [title, setTitle] = useState(task.title);
  const [prompt, setPrompt] = useState(task.prompt);
  const [projectId, setProjectId] = useState(projects.some(p => p.id === task.projectId) ? task.projectId : "");
  const [access, setAccess] = useState<PermissionMode>(task.access);
  const [kind, setKind] = useState<When["kind"]>(task.when.kind);
  const [time, setTime] = useState("time" in task.when ? task.when.time : "09:00");
  const [day, setDay] = useState(task.when.kind === "weekly" ? task.when.day : 1);
  const [minutes, setMinutes] = useState(task.when.kind === "interval" ? task.when.minutes : 60);
  const [at, setAt] = useState(() => local(task.when.kind === "once" ? task.when.at : Date.now() + 60 * 60_000));
  const root = projects.find(p => p.id === projectId)?.root;
  const remote = !!place(root);
  const allowed = remote && access === "autoaccept" ? "edits" : access;
  const when: When = kind === "interval" ? { kind, minutes } : kind === "weekly" ? { kind, time, day }
    : kind === "once" ? { kind, at: new Date(at).getTime() } : kind === "manual" ? { kind } : { kind, time };
  const next = edited(task, { title: title.trim() || prompt.trim().split("\n")[0].slice(0, 60), prompt: prompt.trim(), projectId, access: allowed, when });
  const late = lateOnce(task, when, Date.now());
  const changed = prompt !== task.prompt || title !== task.title || projectId !== task.projectId || access !== task.access || (!!task.seen && JSON.stringify(when) !== JSON.stringify(task.when));
  const ready = validTask(next) && !late;
  const kinds: Record<When["kind"], string> = { interval: t("whenInterval"), daily: t("whenDaily"), weekdays: t("whenWeekdays"), weekly: t("whenWeekly"), once: t("whenOnce"), manual: t("whenManual") };
  const length = (n: number) => new Intl.NumberFormat(lang, { style: "unit", unit: n < 60 ? "minute" : "hour", unitDisplay: "long" }).format(n < 60 ? n : n / 60);
  // 4 January 2026 is a Sunday.
  const weekday = (n: number) => new Date(2026, 0, 4 + n).toLocaleDateString(lang, { weekday: "long" });
  return <>
    <h3>{t(task.title ? "taskEditTitle" : "taskNew")}</h3>
    <form className="mcp-form" data-unsaved={changed || undefined} onSubmit={e => { e.preventDefault(); if (ready) onSave(next); }}>
      <label>{t("taskPrompt")}<textarea autoFocus className="key-input" rows={5} maxLength={8000} value={prompt} placeholder={t("taskPromptHint")} onChange={e => setPrompt(e.target.value)} /></label>
      <label>{t("taskTitle")}<input className="key-input" maxLength={60} value={title} placeholder={prompt.trim().split("\n")[0].slice(0, 60)} onChange={e => setTitle(e.target.value)} /></label>
      <label>{t("taskProject")}<select className="set-select" value={projectId} onChange={e => setProjectId(e.target.value)}>
        {!projectId && <option value="" />}
        {projects.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
      </select></label>
      <div className="task-when">
        <label>{t("taskWhen")}<select className="set-select" value={kind} onChange={e => setKind(e.target.value as When["kind"])}>
          {Object.entries(kinds).map(([id, label]) => <option key={id} value={id}>{label}</option>)}
        </select></label>
        {kind === "weekly" && <label>{t("taskDay")}<select className="set-select" value={day} onChange={e => setDay(Number(e.target.value))}>
          {[1, 2, 3, 4, 5, 6, 0].map(n => <option key={n} value={n}>{weekday(n)}</option>)}
        </select></label>}
        {kind === "interval" && <label>{t("taskEvery")}<select className="set-select" value={minutes} onChange={e => setMinutes(Number(e.target.value))}>
          {INTERVALS.map(n => <option key={n} value={n}>{length(n)}</option>)}
        </select></label>}
        {(kind === "daily" || kind === "weekdays" || kind === "weekly") && <label>{t("taskTime")}<input type="time" required className="key-input" value={time} onChange={e => setTime(e.target.value)} /></label>}
        {kind === "once" && <label>{t("taskTime")}<input type="datetime-local" required className="key-input" value={at} onChange={e => setAt(e.target.value)} /></label>}
      </div>
      {root && <label>{t("taskAccess")}<select className="set-select" value={allowed} onChange={e => setAccess(e.target.value as PermissionMode)}>
        <option value="prompt">{t("askFirst")}</option>
        <option value="edits">{t("autoEdit")}</option>
        {!remote && <option value="autoaccept">{t("allowEverything")}</option>}
      </select></label>}
      {root && <p className="sub">{t(allowed === "autoaccept" ? "taskFull" : "taskAsks")}</p>}
      {late && <p className="set-note" role="alert">{t("taskLate")}</p>}
      <div className="mcp-actions">
        <button type="button" className="set-btn" onClick={onCancel}>{t("cancel")}</button>
        <button className="set-btn primary" disabled={!ready}>{t("save")}</button>
      </div>
    </form>
  </>;
}
