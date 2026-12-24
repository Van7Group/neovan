import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { Trash2 } from "lucide-react";
import type { CustomCommand } from "../../app/commands";
import { useLang } from "../../app/i18n";
import { type PersonalSkill, readSkill } from "../../app/skills";
import { isTauri } from "../../app/updates";

const ORIGIN = { neovan: "NeoVan", claude: "Claude Code", agents: "Codex", opencode: "OpenCode" };

// Skills for all projects. Those of other tools are listed where they lie and can be switched off here.
export function SkillsPage({ busy: working, project, onChange }: { busy: boolean; project?: { name: string; skills: CustomCommand[] }; onChange: () => void }) {
  const { t } = useLang();
  const [skills, setSkills] = useState<PersonalSkill[]>([]);
  const [confirm, setConfirm] = useState("");
  const [problem, setProblem] = useState("");
  const [pending, setPending] = useState(false);
  const busy = working || pending || !isTauri();
  const problems: Record<string, string> = { none: t("skillNone"), exists: t("skillExists"), large: t("skillLarge"), name: t("skillName"), read: t("skillRead") };
  const explain = (error: unknown) => problems[String(error)] ?? t("skillStorage");
  const change = async (command: string, args: Record<string, unknown> = {}) => {
    setPending(true);
    setProblem("");
    try { setSkills(await invoke<PersonalSkill[]>(command, args)); }
    catch (e) { setProblem(explain(e)); }
    finally { setPending(false); setConfirm(""); onChange(); }
  };
  useEffect(() => { if (isTauri()) void invoke<PersonalSkill[]>("skills_list").then(setSkills, () => setProblem(t("skillRead"))); }, []);
  return <>
    <h3>{t("skillsPage")}</h3>
    <p className="sub">{t("skillsSub")}</p>
    {working && <p className="set-note">{t("skillsBusy")}</p>}
    {skills.length > 0 && <div className="set-group">{skills.map(skill => <div className="set-row" key={skill.name}>
      <div className="info">
        <div className="name">/{skill.name.toLowerCase()}<small className="skill-origin">{ORIGIN[skill.source]}</small></div>
        <div className="desc">{readSkill(skill.name, skill.text)?.description ?? t("skillEmpty")}</div>
      </div>
      {confirm === skill.name ? <>
        <button type="button" className="set-btn" onClick={() => setConfirm("")}>{t("cancel")}</button>
        <button type="button" className="set-btn danger" disabled={busy} onClick={() => void change("skills_change", { name: skill.name, enabled: null })}>{t("delete")}</button>
      </> : <>
        <button type="button" aria-label={t("taskOn") + " " + skill.name} aria-pressed={skill.enabled} disabled={busy}
          className={`switch${skill.enabled ? " on" : ""}`} onClick={() => void change("skills_change", { name: skill.name, enabled: !skill.enabled })} />
        {skill.source === "neovan" && <button type="button" className="pv-icon" disabled={busy} title={t("delete")} aria-label={t("delete") + " " + skill.name}
          onClick={() => setConfirm(skill.name)}><Trash2 size={15} /></button>}
      </>}
    </div>)}</div>}
    <button type="button" className="set-btn mcp-add" disabled={busy} onClick={() => void change("skills_add")}>{t("skillAdd")}</button>
    {problem && <p className="set-note" role="alert">{problem}</p>}
    {project && project.skills.length > 0 && <>
      <h4 className="skill-project">{t("skillsProject", { name: project.name })}</h4>
      <div className="set-group">{project.skills.map(skill => <div className="set-row" key={skill.name}>
        <div className="info"><div className="name">/{skill.name}</div><div className="desc">{skill.description}</div></div>
      </div>)}</div>
    </>}
  </>;
}
