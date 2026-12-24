import { useState } from "react";
import { useLang } from "../../app/i18n";
import { type Picked, type Question, reply, type Reply } from "../../app/questions";

// An empty reply means the user skipped the questions and the agent goes on by itself.
export function QuestionDialog({ questions, chat, onReply, onStop }: { questions: Question[]; chat: string; onReply: (reply: Reply) => void; onStop: () => void }) {
  const { t } = useLang();
  const [picked, setPicked] = useState<Picked>({});
  const change = (id: string, next: Partial<Picked[string]>) =>
    setPicked(prev => ({ ...prev, [id]: { ...(prev[id] ?? { picked: [], own: "" }), ...next } }));
  const answers = reply(questions, picked);
  return <div className="approval-backdrop">
    <form className="approval question" role="dialog" aria-modal="true" aria-labelledby="question-title"
      onSubmit={e => { e.preventDefault(); if (Object.keys(answers).length) onReply(answers); }}
      onKeyDown={e => {
        if (e.key !== "Tab") return;
        const all = [...e.currentTarget.querySelectorAll<HTMLElement>("input, button:enabled")];
        const at = all.indexOf(document.activeElement as HTMLElement), next = at + (e.shiftKey ? -1 : 1);
        if (next < 0 || next >= all.length) { e.preventDefault(); all[(next + all.length) % all.length].focus(); }
      }}>
      <h3 id="question-title">{t("questionTitle")}</h3>
      <div className="project-path">{chat}</div>
      <div className="question-list">{questions.map((q, n) => <fieldset key={q.id}>
        <legend>{q.text}</legend>
        {q.options.map((o, i) => <label key={o.value}>
          <input type={q.many ? "checkbox" : "radio"} name={q.id} autoFocus={!n && !i} checked={!!picked[q.id]?.picked.includes(o.value) && (q.many || !picked[q.id].own.trim())}
            onChange={e => change(q.id, q.many
              ? { picked: q.options.map(x => x.value).filter(v => v === o.value ? e.target.checked : picked[q.id]?.picked.includes(v)) }
              : { picked: [o.value], own: "" })} />
          <span>{o.label}{o.about && o.about !== o.label && <small>{o.about}</small>}</span>
        </label>)}
        {q.own && <input className="key-input" aria-label={t("questionOwn")} placeholder={t("questionOwn")} maxLength={2000}
          value={picked[q.id]?.own ?? ""} onChange={e => change(q.id, { own: e.target.value })} />}
      </fieldset>)}</div>
      <footer>
        <button type="button" className="set-btn" onClick={onStop}>{t("stop")}</button>
        <button type="button" className="set-btn" onClick={() => onReply({})}>{t("questionSkip")}</button>
        <button className="set-btn primary" disabled={!Object.keys(answers).length}>{t("questionSend")}</button>
      </footer>
    </form>
  </div>;
}
