import { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { useLang } from "../../app/i18n";
import { type Check, type CheckResult, suggestCheck } from "../../app/check";
import { runCheck } from "../../app/checkRun";
import { place } from "../../app/remote";
import { openModal } from "../ui/modal";

// The command that shows whether the project still works after the agent's edits.
export function CheckDialog({ root, check, onSave, onClose }: { root: string; check?: Check; onSave: (check?: Check) => void; onClose: () => void }) {
  const { t } = useLang();
  const dialog = useRef<HTMLDialogElement>(null);
  const [command, setCommand] = useState(check?.command ?? "");
  const [on, setOn] = useState(check?.on ?? true);
  const [trying, setTrying] = useState(false);
  const [result, setResult] = useState<CheckResult>();
  const closed = useRef(false);
  const typed = useRef(!!check);

  useEffect(() => {
    closed.current = false;
    const back = openModal(dialog.current);
    if (!check) void suggestCheck(path => invoke<string | null>("project_action", { root, action: { tool: "read", path } }), !!place(root))
      .then(found => { if (!closed.current && !typed.current) setCommand(found); });
    return () => { closed.current = true; back(); };
  }, []);

  const attempt = async () => {
    setTrying(true);
    setResult(undefined);
    const said = await runCheck(root, command.trim(), () => closed.current);
    if (closed.current) return;
    setTrying(false);
    setResult(said);
  };

  return <dialog className="remove-project check-dialog" ref={dialog} aria-labelledby="check-title"
    onCancel={e => { e.preventDefault(); onClose(); }}>
    <h3 id="check-title">{t("checkTitle")}</h3>
    <p>{t("checkText")}</p>
    <form className="server-path" onSubmit={e => { e.preventDefault(); if (command.trim() && !trying) void attempt(); }}>
      <input value={command} aria-label={t("checkCommand")} placeholder={t("checkCommand")} spellCheck={false} maxLength={1000} disabled={trying}
        onChange={e => { typed.current = true; setCommand(e.target.value); setResult(undefined); }} />
      <button type="submit" className="set-btn" disabled={!command.trim() || trying}>{t(trying ? "checkRunning" : "checkTry")}</button>
    </form>
    {result && <div role="status"><p>{t(result.broken ? "checkBroken" : result.ok ? "checkPassed" : "checkBad")}</p>
      {result.output && <pre>{result.output}</pre>}</div>}
    <label className="check-on"><input type="checkbox" checked={on} onChange={e => setOn(e.target.checked)} />{t("checkOn")}</label>
    <p>{t(place(root) ? "checkServerNote" : "checkNote")}</p>
    <footer>
      <button type="button" className="set-btn" onClick={onClose}>{t("cancel")}</button>
      <button type="button" className="set-btn primary" disabled={trying} onClick={() => onSave(command.trim() ? { command: command.trim(), on } : undefined)}>{t("save")}</button>
    </footer>
  </dialog>;
}
