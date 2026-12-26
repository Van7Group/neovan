import { ProjectForm } from "../layout/Sidebar";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import {
  Check, Monitor, Moon, Sun, Search,
  Clock, Cpu,
  ChartColumn,
  FolderGit2,
  Info,
  Keyboard,
  Palette,
  Plug, Blocks, Sparkles,
  SlidersHorizontal, Trash2,
  X,
  type LucideIcon,
} from "lucide-react";
import { invoke } from "@tauri-apps/api/core";
import { FocusHome } from "../ui/Confirm";
import { useLang, type Lang } from "../../app/i18n";
import { THEMES } from "../../themes/themes";
import type { CustomCommand } from "../../app/commands";
import type { ProjectItem } from "../../types";
import { APP_VERSION, isTauri, type UpdateCheck } from "../../app/updates";
import { copyText } from "../../app/copyText";
import { report } from "../../app/diagnostics";
import type { Provider } from "../../app/useProvider";
import { codexLabels, codexPathLabel, codexProfileWords, type CodexWindow, type useCodex } from "../../app/codex";
import { McpPage } from "./McpPage";
import { SkillsPage } from "./SkillsPage";
import { TasksPage, type TasksPageProps } from "./TasksPage";
import { ProviderIcon } from "./ProviderKeys";
import { providerInfo } from "../../app/providerList";
import { KeysPage, ModelsPage, LimitsPage } from "./ProviderPages";

export type PageId =
  | "general"
  | "appearance"
  | "shortcuts"
  | "providers"
  | "limits"
  | "models"
  | "mcp"
  | "skills"
  | "tasks"
  | "projects"
  | "about";

type NavItem = { id: PageId; label: string; icon: LucideIcon };

function Row({ name, desc, children }: { name: string; desc?: string; children: React.ReactNode }) {
  return (
    <div className="set-row">
      <div className="info">
        <div className="name">{name}</div>
        {desc && <div className="desc">{desc}</div>}
      </div>
      {children}
    </div>
  );
}

function Toggle({ label, on, onClick }: { label: string; on: boolean; onClick: () => void }) {
  return <button type="button" aria-label={label} aria-pressed={on} className={`switch${on ? " on" : ""}`} onClick={onClick} />;
}

// Windows keeps this choice, so it is read from there each time.
function Autostart() {
  const { t } = useLang();
  const [on, setOn] = useState<boolean>();
  const [failed, setFailed] = useState(false);
  useEffect(() => { void invoke<boolean>("autostart", { on: null }).then(setOn).catch(() => setFailed(true)); }, []);
  const change = () => {
    setFailed(false);
    void invoke<boolean>("autostart", { on: !on }).then(setOn).catch(() => setFailed(true));
  };
  return <>
    <Row name={t("autostart")} desc={t("autostartDesc")}>
      <Toggle label={t("autostart")} on={!!on} onClick={change} />
    </Row>
    {failed && <p className="set-note" role="alert">{t("autostartFailed")}</p>}
  </>;
}

function CodexCard({ codex, locked }: { codex: ReturnType<typeof useCodex>; locked: boolean }) {
  const { t, lang } = useLang();
  const w = codexProfileWords(lang);
  const [name, setName] = useState("");
  const [creating, setCreating] = useState(false);
  const { refreshAccount, loginState: login, account, profileProblem: problem } = codex;
  const on = codex.engine === "codex";
  // The user may have signed in from Codex itself in the meantime.
  const signedOut = on && account?.signedIn === false;
  useEffect(() => { if (signedOut) void refreshAccount(); }, []);
  const signing = login?.status === "starting" || login?.status === "pending";
  const busy = locked || signing || codex.connecting || creating;
  const checking = codex.connecting || codex.accountLoading;
  const ready = on && !!account?.signedIn && !signing;
  const create = async () => {
    if (busy || !name.trim()) return;
    setCreating(true);
    try {
      const made = await codex.createProfile(name);
      if (made) { setName(""); await codex.startLogin(made.id); }
    } finally { setCreating(false); }
  };
  const windowRow = (label: string, value: CodexWindow | null | undefined) => value && <Row name={label}
    desc={value.resetsAt && Number.isFinite(value.resetsAt) ? w.reset + " " + new Date(value.resetsAt * 1000).toLocaleString(lang) : undefined}>
    <span className="kbd">{Math.round(value.usedPercent)}%</span>
  </Row>;
  return <>
    <h4 className="prov-title">Codex</h4>
    <div className="set-group codex-card">
      <div className="set-row prov-row">
        <ProviderIcon info={providerInfo("openai")} />
        <div className="info"><strong className="name">Codex</strong>
          {ready ? <div className="key-state ready" role="status">{t("codexReady")}</div>
            : <div className="desc" role="status">{t(checking && !signing ? "codexChecking" : "codexSub")}</div>}
        </div>
        {on && !ready && !signing && <button type="button" className="set-btn primary" disabled={busy}
          onClick={() => void codex.connect()}>{t("codexSignIn")}</button>}
        {on ? <button type="button" className="set-btn" disabled={busy} onClick={() => codex.setEngine("opencode")}>{t("codexOff")}</button>
          : <button type="button" className="set-btn" disabled={busy} onClick={() => void codex.connect()}>{t("codexOn")}</button>}
      </div>
      {on && login && login.status !== "completed" && <div className="set-row codex-login" role="status">
        {signing ? <>
          {login.userCode && login.verificationUrl ? <>
            <span>{t("codexStep")}</span>
            <code className="kbd profile-code">{login.userCode}</code>
            <a className="set-btn primary" href={login.verificationUrl} target="_blank" rel="noopener noreferrer"
              onClick={() => { void navigator.clipboard.writeText(login.userCode!).catch(() => {}); }}>{t("codexCopyOpen")}</a>
            <span className="pv-muted">{t("codexWaiting")}</span>
          </> : <span>{t("codexChecking")}</span>}
          <button type="button" className="set-btn" onClick={() => void codex.cancelLogin()}>{w.cancel}</button>
        </> : <span>{login.status === "cancelled" ? w.cancelled : w.failed}</span>}
      </div>}
      {on && problem && <div className="set-row codex-login" role="alert">
        <span>{problem === "cli" ? t("codexMissing") : problem === "create" ? w.createFailed : problem === "account" ? w.accountFailed : w.loginFailed}</span>
        {problem === "cli" && <a className="set-btn" href="https://developers.openai.com/codex/cli" target="_blank" rel="noopener noreferrer">{t("codexInstall")}</a>}
      </div>}
      {on && codex.profiles.length > 0 && <div className="set-row">
        <span className="info name">{codexLabels(lang)[1]}</span>
        <select className="set-select" aria-label={codexLabels(lang)[1]} disabled={busy} value={codex.profile} onChange={e => codex.setProfile(e.target.value)}>
          {codex.profiles.map(p => <option key={p.id} value={p.id}>{p.name}{codex.limits[p.id] > Date.now()
            ? " (" + w.reset + " " + new Date(codex.limits[p.id]).toLocaleString(lang) + ")" : ""}</option>)}
        </select>
        <button type="button" className="set-btn" disabled={busy} onClick={() => void codex.connect(true)}>{t("codexAnother")}</button>
      </div>}
      {ready && windowRow(w.primary, account?.primary)}
      {ready && windowRow(w.secondary, account?.secondary)}
      {on && <details className="set-row codex-more">
        <summary>{t("codexMore")}</summary>
        <Row name={w.rotation} desc={w.rotationHelp}>
          <button type="button" className={`switch${codex.rotation ? " on" : ""}`} aria-label={w.rotation}
            aria-pressed={codex.rotation} disabled={busy} onClick={() => codex.setRotation(!codex.rotation)} />
        </Row>
        <Row name={w.newProfile}>
          <form className="pv-line" onSubmit={e => { e.preventDefault(); void create(); }}>
            <input className="key-input" aria-label={w.name} placeholder={w.name} maxLength={40} value={name}
              disabled={busy} onChange={e => setName(e.target.value)} />
            <button type="submit" className="set-btn" disabled={busy || !name.trim()}>{w.create}</button>
          </form>
        </Row>
        <Row name={w.account}>
          <button type="button" className="set-btn" disabled={busy || codex.accountLoading}
            onClick={() => { codex.refreshProfiles(); void refreshAccount(); }}>{t("refresh")}</button>
        </Row>
        <Row name={codexPathLabel(lang)}>
          <input className="key-input" aria-label={codexPathLabel(lang)} value={codex.cliPath}
            disabled={busy} placeholder={"C:\\...\\codex.exe"} onChange={e => codex.setCliPath(e.target.value)} />
        </Row>
      </details>}
    </div>
  </>;
}

interface SettingsDialogProps {
  codex: ReturnType<typeof useCodex>;
  engineLocked: boolean;
  themeMode: "system" | "light" | "dark";
  light: boolean;
  onModeChange: (mode: "system" | "light" | "dark") => void;
  themeId: string;
  onThemeChange: (id: string) => void;
  initialPage: PageId;
  checkForUpdates: () => Promise<UpdateCheck>;
  provider: Provider;
  variant: string;
  onVariantChange: (v: string) => void;
  projects: ProjectItem[];
  onCreateProject: (name: string) => void;
  onPickFolder?: () => void;
  onRemoveProject: (id: string) => void;
  onAssignFolder?: (id: string) => void;
  onRenameProject: (id: string, name: string) => void;
  onOpenProject: (project: ProjectItem) => void;
  autoScroll: boolean;
  onAutoScrollChange: (v: boolean) => void;
  fontSize: number;
  onFontSizeChange: (v: number) => void;
  compact: boolean;
  onCompactChange: (v: boolean) => void;
  motion: boolean;
  hints: boolean;
  onHintsChange: (v: boolean) => void;
  onMotionChange: (v: boolean) => void;
  sidebarOn: boolean;
  onSidebarChange: (v: boolean) => void;
  skills: { project?: { name: string; skills: CustomCommand[] }; onChange: () => void };
  tasks: Omit<TasksPageProps, "projects">;
  onClose: () => void;
}

export default function SettingsDialog({
  codex, engineLocked,
  themeMode, light, onModeChange, themeId,
  onThemeChange,
  initialPage,
  checkForUpdates,
  provider,
  variant,
  onVariantChange,
  projects, onCreateProject, onPickFolder, onRemoveProject, onRenameProject, onOpenProject, onAssignFolder,
  autoScroll,
  onAutoScrollChange,
  fontSize,
  onFontSizeChange,
  compact,
  onCompactChange,
  motion, hints, onHintsChange,
  onMotionChange,
  sidebarOn,
  onSidebarChange,
  skills,
  tasks,
  onClose,
}: SettingsDialogProps) {
  const { t, lang, setLang } = useLang();
  const [editingProject, setEditingProject] = useState("");
  const [themeSearch, setThemeSearch] = useState("");
  const palette = THEMES.map(th => ({
    ...th, ...(light ? th.light : {}),
    name: th.id === "white" ? t(light ? "whiteTheme" : "graphiteTheme") : th.name,
  }));
  const current = palette.find(th => th.id === themeId);
  const matches = palette.filter(th => th.name.toLowerCase().includes(themeSearch.trim().toLowerCase()));
  const [page, setPage] = useState<PageId>(initialPage);

  const dialog = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const previous = document.activeElement;
    dialog.current?.querySelector<HTMLElement>(".nav-item.active")?.focus({ preventScroll: true });
    return () => { if (previous instanceof HTMLElement && previous.isConnected) previous.focus({ preventScroll: true }); };
  }, []);

  const themes = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const list = themes.current;
    const active = list?.querySelector<HTMLButtonElement>('[aria-pressed="true"]');
    if (list && active && !themeSearch) list.scrollTop = active.offsetTop - (list.clientHeight - active.offsetHeight) / 2;
  }, [page, themeSearch]);

  const GROUPS: { label: string; items: NavItem[] }[] = [
    {
      label: t("groupApp"),
      items: [
        { id: "general", label: t("general"), icon: SlidersHorizontal },
        { id: "appearance", label: t("appearance"), icon: Palette },
        { id: "shortcuts", label: t("shortcuts"), icon: Keyboard },
      ],
    },
    {
      label: t("groupServer"),
      items: [
        { id: "providers", label: t("providers"), icon: Plug },
        { id: "limits", label: t("limits"), icon: ChartColumn },
        { id: "models", label: t("modelsPage"), icon: Cpu },
        { id: "mcp", label: t("mcpPage"), icon: Blocks },
        { id: "skills", label: t("skillsPage"), icon: Sparkles },
        { id: "tasks", label: t("tasksNav"), icon: Clock },
        { id: "projects", label: t("projectsPage"), icon: FolderGit2 },
      ],
    },
    {
      label: t("more"),
      items: [{ id: "about", label: t("about"), icon: Info }],
    },
  ];

  // A form with typed text is not dropped by one key or a click beside the window.
  const [leaving, setLeaving] = useState<{ go: () => void }>();
  const asking = !!leaving;
  const leave = (go: () => void) => { if (dialog.current?.querySelector("[data-unsaved]")) setLeaving({ go }); else go(); };
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.isComposing || e.defaultPrevented || document.querySelector("dialog[open], .approval-backdrop")) return;
      if (e.key === "Escape" && e.target instanceof HTMLInputElement && e.target.type === "search" && e.target.value) return;
      if (e.key === "Escape") { e.preventDefault(); if (asking) setLeaving(undefined); else leave(onClose); return; }
      if (e.key !== "Tab" || !dialog.current) return;
      const items = Array.from(dialog.current.querySelectorAll<HTMLElement>(
        "button:enabled, input:enabled, select:enabled, textarea:enabled, a[href], summary, [tabindex='0']",
      )).filter(el => el.tabIndex >= 0 && el.getClientRects().length);
      const first = items[0], last = items.at(-1);
      if (!first || !last) return;
      if (!dialog.current.contains(document.activeElement) || document.activeElement === (e.shiftKey ? first : last)) {
        e.preventDefault();
        (e.shiftKey ? last : first).focus();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose, asking]);

  const [copied, setCopied] = useState<"copyDetails" | "copied" | "copyFailed">("copyDetails");
  const [upd, setUpd] = useState<UpdateCheck | "checking" | null>(null);
  const runUpdateCheck = async () => {
    setUpd("checking");
    setUpd(await checkForUpdates());
  };
  const updDesc = !upd
    ? t("updIdle")
    : upd === "checking"
      ? t("checking")
      : upd.status === "latest"
        ? t("latestVersion", { version: upd.version })
        : upd.status === "available"
          ? t("updateAvailableSettings", { version: upd.version })
          : upd.status === "none"
            ? t("noReleases")
            : t("updateCheckFailed", { message: upd.message });

  return (
    <div className="dialog-scrim" onClick={() => leave(onClose)}>
      <div ref={dialog} className="settings-dialog" aria-label={t("settings")} onClick={(e) => e.stopPropagation()} role="dialog" aria-modal="true">
        <nav className="settings-nav">
          <h2>{t("settings")}</h2>
          {GROUPS.map((g) => (
            <div key={g.label}>
              <div className="nav-group-label">{g.label}</div>
              {g.items.map(({ id, label, icon: Icon }) => (
                <button
                  key={id}
                  type="button"
                  className={`nav-item${page === id ? " active" : ""}`}
                  aria-current={page === id ? "page" : undefined}
                  onClick={() => { if (id !== page) leave(() => { setThemeSearch(""); setPage(id); }); }}
                >
                  <Icon size={15} />
                  {label}
                </button>
              ))}
            </div>
          ))}
        </nav>

        <div className="settings-body">
          {asking && <FocusHome className="settings-leave" role="alertdialog" aria-label={t("unsavedForm")}>
            <span>{t("unsavedForm")}</span>
            <button type="button" className="set-btn" autoFocus onClick={() => setLeaving(undefined)}>{t("keepEditing")}</button>
            <button type="button" className="set-btn danger" onClick={() => { leaving?.go(); setLeaving(undefined); }}>{t("dropForm")}</button>
          </FocusHome>}
          <div className="settings-body-head">
            <button type="button" className="x" onClick={() => leave(onClose)} aria-label={t("close")}>
              <X size={16} />
            </button>
          </div>
          <div className="settings-scroll" key={page}>
            <div className="col">
              {page === "general" && (
                <>
                  <h3>{t("general")}</h3>
                  <p className="sub">{t("generalSub")}</p>
                  <div className="set-group">
                    <Row name={t("language")} desc={t("languageDesc")}>
                      <select aria-label={t("language")}
                        className="set-select"
                        value={lang}
                        onChange={(e) => setLang(e.target.value as Lang)}
                      >
                        <option value="en">English</option>
                        <option value="ru">Русский</option>
                        <option value="uk">Українська</option>
                        <option value="ro">Română</option>
                      </select>
                    </Row>
                    <Row name={t("autoScroll")} desc={t("autoScrollDesc")}>
                      <Toggle label={t("autoScroll")} on={autoScroll} onClick={() => onAutoScrollChange(!autoScroll)} />
                    </Row>
                    <Row name={t("hintsRow")} desc={t("hintsDesc")}>
                      <Toggle label={t("hintsRow")} on={hints} onClick={() => onHintsChange(!hints)} />
                    </Row>
                    {isTauri() && <Autostart />}
                  </div>
                </>
              )}

              {page === "appearance" && (
                <>
                  <h3>{t("appearance")}</h3>
                  <div className="theme-controls">
                    <strong>{current?.name}</strong>
                    <div className="source-switch" role="group" aria-label={t("colorMode")}>
                      {(["system", "light", "dark"] as const).map((mode, i) => {
                        const Icon = [Monitor, Sun, Moon][i];
                        return <button type="button" key={mode} aria-pressed={themeMode === mode}
                          onClick={() => onModeChange(mode)}><Icon size={14} />{t(mode)}</button>;
                      })}
                    </div>
                  </div>
                  <div className="theme-browser">
                    <label className="pv-search"><Search size={15} />
                      <input type="search" value={themeSearch} onChange={e => setThemeSearch(e.target.value)}
                        placeholder={t("searchThemes")} aria-label={t("searchThemes")}
                        onKeyDown={e => {
                          if (e.key === "Escape" && themeSearch) {
                            e.stopPropagation(); e.preventDefault(); setThemeSearch("");
                          }
                        }} />
                      <span>{matches.length}</span>
                    </label>
                    <div ref={themes} className="theme-grid" role="group" aria-label={t("themesRow")} key={themeSearch}>
                      {matches.map(th => (
                        <button key={th.id} type="button" className="theme-card" title={th.name}
                          aria-pressed={th.id === themeId} onClick={() => onThemeChange(th.id)}>
                          <span className="theme-swatch" style={{ background: th.neutral }}>
                            <i style={{ background: th.primary }} />
                            <i style={{ background: th.ink }} />
                          </span>
                          <span className="theme-name">{th.name}</span>
                          {th.id === themeId && <Check size={14} />}
                        </button>
                      ))}
                      {!matches.length && <p role="status">{t("noMatches")}</p>}
                    </div>
                  </div>
                  <div className="set-group appearance-options">
                    <Row name={t("fontSizeChat")} desc={t("askSomething")}>
                      <select aria-label={t("fontSizeChat")}
                        className="set-select"
                        value={fontSize}
                        onChange={(e) => onFontSizeChange(Number(e.target.value))}
                      >
                        <option value="13">13</option>
                        <option value="14">14</option>
                        <option value="15">15</option>
                        <option value="16">16</option>
                      </select>
                    </Row>
                    <Row name={t("compactMode")} desc={t("compactDesc")}>
                      <Toggle label={t("compactMode")} on={compact} onClick={() => onCompactChange(!compact)} />
                    </Row>
                    <Row name={t("showSidebarRow")} desc={t("showSidebarDesc")}>
                      <Toggle label={t("showSidebarRow")} on={sidebarOn} onClick={() => onSidebarChange(!sidebarOn)} />
                    </Row>
                    <Row name={t("animations")} desc={t("animationsDesc")}>
                      <Toggle label={t("animations")} on={motion} onClick={() => onMotionChange(!motion)} />
                    </Row>
                  </div>
                </>
              )}

              {page === "shortcuts" && (
                <>
                  <h3>{t("shortcuts")}</h3>
                  <p className="sub">{t("shortcutsSub")}</p>
                  <div className="set-group">
                    <Row name={t("palette")} desc={t("commandMenuDesc")}>
                      <span className="kbd">Ctrl+P</span>
                    </Row>
                    <Row name={t("newSession")}>
                      <span className="kbd">Ctrl+N</span>
                    </Row>
                    <Row name={t("sidebar")}>
                      <span className="kbd">Ctrl+B</span>
                    </Row>
                    <Row name={t("settings")}>
                      <span className="kbd">Ctrl+,</span>
                    </Row>
                  </div>
                </>
              )}

              {provider.saveFailed && <p role="alert" className="set-note">{t("storageFailed")}</p>}
              {page === "providers" && <KeysPage provider={provider} codex={isTauri() && <CodexCard codex={codex} locked={engineLocked} />} onLimits={() => leave(() => setPage("limits"))} />}
              {page === "limits" && <LimitsPage provider={provider} onAdd={() => leave(() => setPage("providers"))} />}
              {page === "models" && (
                <ModelsPage provider={provider} variant={variant} onVariantChange={onVariantChange}
                  onAdd={() => leave(() => setPage("providers"))} />
              )}

              {page === "mcp" && <McpPage busy={provider.working} />}

              {page === "skills" && <SkillsPage {...skills} busy={provider.working} />}
              {page === "tasks" && <TasksPage {...tasks} projects={projects} />}

              {page === "projects" && (
                <>
                  <h3>{t("projectsPage")}</h3>
                  <p className="sub">{t("projectsSub")}</p>
                  {editingProject === "new"
                    ? <ProjectForm onSave={onCreateProject} onCancel={() => setEditingProject("")} />
                    : <button className="set-btn" style={{ marginBottom: 14 }} onClick={() => onPickFolder ? onPickFolder() : setEditingProject("new")}>{t("newProject")}</button>}
                  <div className="set-group">
                    {projects.map((p) => editingProject === p.id
                      ? <ProjectForm key={p.id} name={p.name} onCancel={() => setEditingProject("")}
                          onSave={name => { onRenameProject(p.id, name); setEditingProject(""); }} />
                      : (
                      <Row key={p.id} name={p.name} desc={p.root || t("sessionsCount", { count: p.sessions.length })}>
                        {onAssignFolder && <button className="set-btn" onClick={() => onAssignFolder(p.id)}>{t(p.root ? "changeFolder" : "assignFolder")}</button>}
                        <button className="set-btn" onClick={() => setEditingProject(p.id)}>{t("rename")}</button>
                        <button className="set-btn" onClick={() => onOpenProject(p)}>{t("openProject")}</button>
                        <button className="pv-icon" title={t("removeProject")} aria-label={t("removeProject") + " " + p.name}
                          onClick={() => onRemoveProject(p.id)}><Trash2 size={15} /></button>
                      </Row>
                    ))}
                  </div>
                </>
              )}

              {page === "about" && (
                <>
                  <h3>{t("about")}</h3>
                  <p className="sub">{t("aboutSub")}</p>
                  <div className="set-group">
                    <Row name={t("version")}><span className="kbd">{APP_VERSION}</span></Row>
                    <Row name={t("updates")} desc={updDesc}>
                      {upd && upd !== "checking" && upd.status === "available" ? (
                        <a className="set-btn primary" href={upd.url} target="_blank" rel="noreferrer">
                          {t("openRelease")}
                        </a>
                      ) : (
                        <button
                          type="button"
                          className="set-btn"
                          onClick={() => void runUpdateCheck()}
                          disabled={upd === "checking"}
                        >
                          {t("checkUpdates")}
                        </button>
                      )}
                    </Row>
                    <Row name={t("diagnostics")} desc={t("diagnosticsHint")}>
                      <button type="button" className="set-btn" onClick={() => void copyText(report(APP_VERSION)).then(ok => {
                        setCopied(ok ? "copied" : "copyFailed");
                        window.setTimeout(() => setCopied("copyDetails"), 1500);
                      })}>{t(copied)}</button>
                    </Row>
                    <Row name={t("interfaceRow")}><span className="kbd">React + Vite + TypeScript</span></Row>
                    <Row name={t("themesRow")}><span className="kbd">{t("themesValue", { count: THEMES.length })}</span></Row>
                  </div>
                </>
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
