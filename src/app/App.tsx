import { invoke } from "@tauri-apps/api/core";
import { isTauri } from "./updates";
import { type EngineStage, localChat, stopLocal } from "./localOpenCode";
import { runTeam } from "./team";
import { useRunLabels } from "../components/chat/RunCard";
import { SessionMeters } from "../components/layout/SessionMeters";
import { ChangeList } from "../components/chat/Changes";
import { automatic, type PermissionMode } from "./access";
import { runAgent, type Approval } from "./agent";
import { useApproval, FileBrowser } from "./ProjectTools";
import { Activity, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { X } from "lucide-react";
import Titlebar from "../components/layout/Titlebar";
import Sidebar from "../components/layout/Sidebar";
import SessionHeader from "../components/layout/SessionHeader";
import MessageList from "../components/chat/MessageList";
import Composer from "../components/chat/Composer";
import SettingsDialog, { type PageId } from "../components/settings/SettingsDialog";
import { effortOptions } from "./provider";
import { profileCandidates, rotationOrder, withCandidates } from "./fallback";
import { agents } from "../data/mock";
import { DEFAULT_THEME_ID, THEMES } from "../themes/themes";
import { useUpdates } from "./useUpdates";
import "./workspace.css";
import { removeProject, recordRun, restoreWorkspace, saveWorkspace, SESSION_KEY, type TeamRun } from "./sessions";
import { useProvider } from "./useProvider";
import { withQuotes, type Quote } from "./quotes";
import type { ChatMessage } from "./protocols";
import type { Block, ProjectIcon, ProjectItem } from "../types";
import { LanguageProvider, newTitles, useLang } from "./i18n";
import { changeLog, type FileChange } from "./diff";

const THEME_KEY = "neovan-theme";
const AUTOSCROLL_KEY = "neovan-autoscroll";
const FONT_SIZE_KEY = "neovan-font-size";
const COMPACT_KEY = "neovan-compact";
const MOTION_KEY = "neovan-motion";
function loadBool(key: string, fallback: boolean): boolean {
  const v = localStorage.getItem(key);
  return v === null ? fallback : v === "1";
}

interface PaletteCommand {
  label: string;
  hint?: string;
  run: () => void;
}

function CommandPalette({
  commands,
  onClose,
}: {
  commands: PaletteCommand[];
  onClose: () => void;
}) {
  const { t } = useLang();
  const [query, setQuery] = useState("");
  const [selected, setSelected] = useState(0);
  const filtered = commands.filter((c) =>
    c.label.toLowerCase().includes(query.trim().toLowerCase()),
  );

  const runAt = (index: number) => {
    const cmd = filtered[index];
    if (!cmd) return;
    onClose();
    cmd.run();
  };

  return (
    <div className="palette-scrim" onClick={onClose}>
      <div className="palette" onClick={(e) => e.stopPropagation()} role="dialog" aria-label={t("palette")}>
        <input
          autoFocus
          value={query}
          onChange={(e) => {
            setQuery(e.target.value);
            setSelected(0);
          }}
          onKeyDown={(e) => {
            if (e.key === "Escape") onClose();
            if (e.key === "ArrowDown") {
              e.preventDefault();
              setSelected((s) => Math.min(s + 1, Math.max(filtered.length - 1, 0)));
            }
            if (e.key === "ArrowUp") {
              e.preventDefault();
              setSelected((s) => Math.max(s - 1, 0));
            }
            if (e.key === "Enter") {
              e.preventDefault();
              runAt(selected);
            }
          }}
          placeholder={t("palettePlaceholder")}
        />
        <div className="palette-list">
          {filtered.map((c, i) => (
            <button
              key={c.label}
              type="button"
              className={`palette-item${i === selected ? " active" : ""}`}
              onMouseEnter={() => setSelected(i)}
              onClick={() => runAt(i)}
            >
              <span>{c.label}</span>
              {c.hint && <span className="kbd">{c.hint}</span>}
            </button>
          ))}
          {filtered.length === 0 && <div className="palette-empty">{t("paletteEmpty")}</div>}
        </div>
      </div>
    </div>
  );
}

function Shell() {
  const { t, lang } = useLang();
  const [sideOpen, setSideOpen] = useState(() => loadBool("neovan-sidebar", true));
  useEffect(() => { localStorage.setItem("neovan-sidebar", sideOpen ? "1" : "0"); }, [sideOpen]);
  const [panelOpen, setPanelOpen] = useState(false);
  const [settingsPage, setSettingsPage] = useState<PageId | null>(null);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [autoScroll, setAutoScroll] = useState(() => loadBool(AUTOSCROLL_KEY, true));
  const [compact, setCompact] = useState(() => loadBool(COMPACT_KEY, false));
  const [motion, setMotion] = useState(() => loadBool(MOTION_KEY, true));
  const [fontSize, setFontSize] = useState(() => {
    const v = Number(localStorage.getItem(FONT_SIZE_KEY));
    return Number.isInteger(v) && v >= 13 && v <= 16 ? v : 15;
  });
  const [initial] = useState(() => restoreWorkspace(localStorage.getItem(SESSION_KEY)));
  const [removeId, setRemoveId] = useState("");
  const removal = useRef<HTMLDialogElement>(null);
  useEffect(() => { if (removeId) removal.current?.showModal(); }, [removeId]);
  const [projects, setProjects] = useState(initial.projects);
  const [activeProjectId, setActiveProjectId] = useState(initial.activeProjectId);
  const [activeSessionId, setSessionId] = useState(initial.activeSessionId);
  const [agentView, setAgentView] = useState<{ run: string; index: number }>();
  // Selecting a parent also leaves its agent when the session ID stays the same.
  const selectChat = (id: string) => {
    setSessionId(id);
    setAgentView(undefined);
  };
  const [blocksBySession, setBlocksBySession] = useState(initial.blocksBySession);
  const [drafts, setDrafts] = useState(initial.drafts);
  const [quoteDrafts, setQuoteDrafts] = useState(initial.quoteDrafts ?? {});
  const focusQuote = useRef("");
  const updateQuotes = (quotes: Quote[], sid = activeSessionId) => setQuoteDrafts(prev => {
    const next = { ...prev };
    if (quotes.length) next[sid] = quotes;
    else delete next[sid];
    return next;
  });
  const addQuote = useCallback((text: string, source: string) => {
    const item = { id: crypto.randomUUID(), source, text, comment: "" };
    focusQuote.current = item.id;
    setQuoteDrafts(prev => ({ ...prev, [activeSessionId]: [...(prev[activeSessionId] ?? []), item] }));
    setAgentView(undefined);
  }, [activeSessionId]);
  const [saveFailed, setSaveFailed] = useState(false);
  const [granted, setGranted] = useState<string[]>([]);
  const [checkedRoot, setCheckedRoot] = useState<string>();
  const [folderError, setFolderError] = useState("");
  const [revision, setRevision] = useState(0);
  const picking = useRef(false);
  const stopped = useRef(false);
  const approval = useApproval();
  const createProject = (name: string, sid: string = crypto.randomUUID(), root?: string) => {
    const id = crypto.randomUUID();
    const session = { id: sid, title: t("newSession"), letter: "N" };
    setProjects(ps => [...ps, { id, name, root, dot: "#4f83cc", icon: "folder", sessions: [session] }]);
    setActiveProjectId(id);
    selectChat(sid);
    setSettingsPage(null);
  };
  const forgetFolder = (root?: string) => {
    if (!root) return;
    setGranted(paths => paths.filter(path => path !== root));
    if (isTauri()) void invoke("forget_project", { root }).catch(e => setFolderError(String(e)));
  };
  const pickFolder = async (target?: string) => {
    if (picking.current) return;
    if (target && workingSession.current) {
      setSettingsPage(null);
      setFolderError(lang === "ru" ? "Сначала дождитесь завершения работы агента." : "Wait for the agent to finish first.");
      return;
    }
    picking.current = true;
    setFolderError("");
    try {
      const root = await invoke<string | null>("pick_project");
      if (!root) return;
      const project = projects.find(p => p.root === root);
      if (target) {
        const current = projects.find(p => p.id === target);
        if (!current || workingSession.current) return;
        setSettingsPage(null);
        if (project && project.id !== target) {
          setFolderError(lang === "ru" ? "Папка уже назначена проекту «" + project.name + "»." : "Folder already assigned to " + project.name + ".");
          return;
        }
        if (current.root !== root) {
          forgetFolder(current.root);
          if (provider.local) stopLocal();
          setProjects(ps => ps.map(p => p.id === target ? { ...p, root, sessions: p.sessions.map(s => ({ ...s, permission: undefined })) } : p));
        }
        openSession(current, current.id === activeProjectId ? activeSessionId : current.sessions[0].id);
      } else if (project) {
        setSettingsPage(null);
        setActiveProjectId(project.id);
        selectChat(project.id === activeProjectId ? activeSessionId : project.sessions[0].id);
      } else {
        createProject(root.split(/[\\/]/).pop() || root, undefined, root);
      }
      setGranted(paths => paths.includes(root) ? paths : [...paths, root]);
      setPanelOpen(true);
      setRevision(n => n + 1);
    } catch (e) { setSettingsPage(null); setFolderError(String(e)); }
    finally { picking.current = false; }
  };
  const setDraft = (value: string) => {
    if (value && !activeProjectId) createProject(t("chats"), activeSessionId);
    setDrafts(previous => {
      const next = { ...previous };
      if (value) next[activeSessionId] = value;
      else delete next[activeSessionId];
      return next;
    });
  };
  const [selectedAgent, setAgent] = useState(agents[0]);
  const [runs, setRuns] = useState(initial.runs);
  const savedRuns = useRef(runs);
  const [archiveLimited, setArchiveLimited] = useState(false);
  const chatRuns = useMemo(() => runs.filter(run => run.sid === activeSessionId), [runs, activeSessionId]);
  // An agent of a run opened as its own chat.
  const viewed = agentView && chatRuns.find(run => run.id === agentView.run)?.jobs[agentView.index];
  const openAgent = useCallback((run: string, index: number) => setAgentView({ run, index }), []);
  const [working, setWorking] = useState(false);
  const provider = useProvider(working);
  const [chatStage, setChatStage] = useState<EngineStage>();
  const [effort, setVariant] = useState(() => localStorage.getItem("neovan-effort") ?? "Auto");
  const variant = effortOptions(provider.selected).includes(effort) ? effort : "Auto";
  useEffect(() => { localStorage.setItem("neovan-effort", effort); }, [effort]);
  const [startedAt, setStartedAt] = useState(0);
  const [themeMode, setThemeMode] = useState<"system" | "light" | "dark">(() => {
    const saved = localStorage.getItem("neovan-theme-mode");
    if (saved === "dark" || saved === "light" || saved === "system") return saved;
    const prior = localStorage.getItem(THEME_KEY);
    return prior === "white" ? "light" : prior ? "dark" : "system";
  });
  const [systemLight, setSystemLight] = useState(() => window.matchMedia("(prefers-color-scheme: light)").matches);
  const light = themeMode === "system" ? systemLight : themeMode === "light";
  useEffect(() => {
    const query = window.matchMedia("(prefers-color-scheme: light)");
    const update = () => setSystemLight(query.matches);
    update();
    query.addEventListener("change", update);
    return () => query.removeEventListener("change", update);
  }, []);
  const [themeId, setThemeId] = useState<string>(
    () => {
      const saved = localStorage.getItem(THEME_KEY);
      return THEMES.find(theme => theme.id === saved)?.id ?? DEFAULT_THEME_ID;
    },
  );
  const workingSession = useRef<string | null>(null);
  const updates = useUpdates(lang, working);
  const connectionStage = provider.engineStage ?? (workingSession.current === activeSessionId ? chatStage : undefined);

  useEffect(() => {
    const save = () => {
      try {
        const kept = saveWorkspace({ projects, activeProjectId, activeSessionId, blocksBySession, drafts, quoteDrafts, runs }, localStorage);
        // Keep the live panel usable even when the browser cannot persist all reports.
        savedRuns.current = runs;
        setArchiveLimited(kept !== runs);
        setSaveFailed(false);
      } catch {
        setSaveFailed(true);
      }
    };
    if (savedRuns.current !== runs || (!working && !drafts[activeSessionId] && !quoteDrafts[activeSessionId]?.length)) return save();
    // Avoid serializing the whole history on every streamed token.
    const timer = window.setTimeout(save, 250);
    const onHide = () => { if (document.hidden) save(); };
    document.addEventListener("visibilitychange", onHide);
    window.addEventListener("pagehide", save);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", onHide);
      window.removeEventListener("pagehide", save);
    };
  }, [projects, activeProjectId, activeSessionId, blocksBySession, drafts, quoteDrafts, working, runs]);

  useLayoutEffect(() => {
    document.documentElement.dataset.mode = light ? "light" : "dark";
    document.documentElement.dataset.theme = themeId;
    localStorage.setItem("neovan-theme-mode",themeMode);
    localStorage.setItem(THEME_KEY, themeId);
  }, [themeId, themeMode, light]);

  useEffect(() => {
    localStorage.setItem(AUTOSCROLL_KEY, autoScroll ? "1" : "0");
  }, [autoScroll]);

  useEffect(() => {
    localStorage.setItem(COMPACT_KEY, compact ? "1" : "0");
  }, [compact]);

  useEffect(() => {
    localStorage.setItem(MOTION_KEY, motion ? "1" : "0");
  }, [motion]);

  useEffect(() => {
    localStorage.setItem(FONT_SIZE_KEY, String(fontSize));
    document.documentElement.style.setProperty("--chat-size", `${fontSize}px`);
  }, [fontSize]);

  // No WebView2/browser context menu in the desktop app (except text fields).
  useEffect(() => {
    const onContextMenu = (e: MouseEvent) => {
      const t = e.target;
      if (t instanceof HTMLInputElement || t instanceof HTMLTextAreaElement) return;
      // Sidebar project/session rows open our own context menus.
      if (t instanceof Element && t.closest(".proj-head, .session-row, .ctx-menu")) return;
      e.preventDefault();
    };
    document.addEventListener("contextmenu", onContextMenu);
    return () => document.removeEventListener("contextmenu", onContextMenu);
  }, []);


  const activeProject = projects.find((p) => p.id === activeProjectId) ?? projects[0];
  const root = activeProject?.root;
  const background = working && workingSession.current !== activeSessionId
    ? projects.find(p => p.sessions.some(s => s.id === workingSession.current)) : undefined;
  const connected = !!root && granted.includes(root);
  const restoring = !!root && isTauri() && !connected && checkedRoot !== root;
  // Check only the visible project. A slow or disconnected drive must not block other chats.
  useEffect(() => {
    if (!root || !restoring) return;
    let active = true;
    void invoke<boolean>("restore_project", {root}).then(ok => {
      if (active && ok === true) setGranted(paths => paths.includes(root) ? paths : [...paths,root]);
    }).catch(e => {
      if (active) setFolderError(String(e));
    }).finally(() => {
      if (active) setCheckedRoot(root);
    });
    return () => { active = false; };
  }, [root, restoring]);
  const agent = selectedAgent === "Orchestrator" && (!root || !provider.local) ? "Build" : selectedAgent;
  const team = agent === "Orchestrator" ? provider.team : undefined;
  // Access belongs to the chat and its folder. Changing the agent or model keeps it.
  const permissionScope = JSON.stringify([root, provider.local]);
  const saved = activeProject?.sessions.find(s => s.id === activeSessionId)?.permission;
  const access = saved?.scope === permissionScope && (saved.mode === "edits" || saved.mode === "autoaccept")
    ? saved.mode : "prompt";
  const chooseAccess = (mode: PermissionMode, sid = activeSessionId) => {
    setProjects(ps => ps.map(p => !p.sessions.some(s => s.id === sid) ? p : { ...p,
      sessions: p.sessions.map(s => s.id !== sid ? s : { ...s,
        permission: mode === "prompt" ? undefined : {scope: permissionScope, mode} })
    }));
  };
  // A run keeps the access it started with, even while another chat is open.
  const grantedNow = useRef(granted);
  useEffect(() => { grantedNow.current = granted; }, [granted]);
  const activeTitle =
    activeProject?.sessions.find((s) => s.id === activeSessionId)?.title ?? t("sessionFallback");
  const blocks = blocksBySession[activeSessionId] ?? [];

  const runLabels = useRunLabels();
  const agentBlocks = useMemo<Block[] | undefined>(() => viewed && [
    { type: "user", text: viewed.task },
    { type: "assistant", text: viewed.log || viewed.report || "", changes: viewed.changes },
  ], [viewed]);
  const lastChanges = useMemo(() => viewed ? viewed.changes : blocks.reduce<FileChange[] | undefined>((found, b) =>
    b.type === "assistant" && b.changes?.length ? b.changes : found, undefined), [blocks, viewed]);

  // Rough context estimate: ~4 chars per token (label only, not a bill).
  const counts = useMemo(() => {
    let total = 0, user = 0, previous = "";
    for (const block of agentBlocks ?? blocks) {
      if (block.type === "user") {
        const size = withQuotes(block.text, block.quotes).length;
        total += size;
        user += size;
        previous = block.text;
      } else if ("text" in block) total += block.text.length;
    }
    return {tokens: Math.round(total / 4), userTokens: Math.round(user / 4), previous};
  }, [blocks, agentBlocks]);
  const meters = {
    provider, userTokens: counts.userTokens, tokens: counts.tokens,
    messages: (agentBlocks ?? blocks).length,
    modelName: viewed ? viewed.model ?? t("agentsLabel") : team?.lead.name,
    onLimits: () => setSettingsPage("limits"),
  };
  const setLastAssistantText = (sid: string, value: string) => {
    setBlocksBySession((m) => {
      const arr = [...(m[sid] ?? [])];
      const last = arr[arr.length - 1];
      arr[arr.length - 1] = { ...(last?.type === "assistant" && last), type: "assistant", text: value };
      return { ...m, [sid]: arr };
    });
  };

  const setChanges = (sid: string, changes: FileChange[]) => setBlocksBySession(m => {
    const arr = [...(m[sid] ?? [])];
    const last = arr[arr.length - 1];
    if (last?.type !== "assistant") return m;
    arr[arr.length - 1] = { ...last, changes };
    return { ...m, [sid]: arr };
  });

  // "resume" continues the last run of this chat under the same request and reply.
  const send = (text: string, historyText?: string, resume?: TeamRun): boolean => {
    if (workingSession.current || updates.installing || !provider.selected?.ready) return false;
    if (restoring) return false;
    if (root && !connected) { void pickFolder(activeProjectId); return false; }
    stopped.current = false;
    const sid = activeSessionId;
    if (!activeProjectId) createProject(t("chats"), sid);
    // Name a new chat after its first request.
    const requestTitle = text.trim() || quoteDrafts[sid]?.find(q => q.comment.trim())?.comment.trim() || "";
    const title = requestTitle.split("\n")[0].replace(/^[#*\s]+/, "").slice(0, 60);
    if (title && !blocksBySession[sid]?.length) setProjects(ps => ps.map(p => ({ ...p, sessions: p.sessions.map(s =>
      s.id === sid && newTitles.includes(s.title) ? { ...s, title } : s) })));
    workingSession.current = sid;
    setStartedAt(Date.now());
    const crew = resume ? provider.team : team;
    const quotes = resume ? undefined : quoteDrafts[sid];
    const earlier = resume ? (blocksBySession[sid] ?? []).slice(0, resume.at! - 1) : blocksBySession[sid] ?? [];
    const history: ChatMessage[] = [
      {
        role: "system",
        content: t("systemPrompt", { agent }),
      },
      ...earlier
        .filter((b): b is Extract<Block, { type: "user" } | { type: "assistant" }> =>
          b.type === "user" || b.type === "assistant",
        )
        .map((b) => ({ role: b.type, content: b.type === "user" ? withQuotes(b.text, b.quotes) : b.text })),
      { role: "user", content: withQuotes(historyText ?? text, quotes) },
    ];
    const priorChanges = resume ? (blocksBySession[sid]?.[resume.at!] as { changes?: FileChange[] } | undefined)?.changes ?? [] : [];
    if (resume) setLastAssistantText(sid, "");
    else setBlocksBySession((m) => ({
      ...m,
      [sid]: [
        ...(m[sid] ?? []),
        { type: "user", text, ...(quotes?.length && { quotes }) },
        { type: "assistant", text: "" },
      ],
    }));
    setWorking(true);

    let textSoFar = "";
    const model = crew?.lead ?? provider.selected;
    let mode: PermissionMode = access;
    const held = () => !!root && !stopped.current && grantedNow.current.includes(root);
    const always = (action: Approval) => () => {
      mode = action.kind === "run" ? "autoaccept" : "edits";
      chooseAccess(mode, sid);
    };
    const approve = (action: Approval) => {
      if (!root || !held()) return Promise.resolve(false);
      if (automatic(mode, agent, action, root)) return Promise.resolve(true);
      return approval.ask(root, model.name, action, agent === "Build" ? always(action) : undefined);
    };
    const log = root ? changeLog(root) : undefined;
    let step = 0;
    const request = (onText: (value: string) => void) =>
      provider.local ? withCandidates(
        profileCandidates([model.id, ...provider.spare], rotationOrder(provider.profile, provider.profiles)),
        provider.limitsOf(), () => stopped.current,
        ({ model: candidateModel, profile }) => localChat(candidateModel, history, onText, () => stopped.current, profile, sid, root ? {
          root, mode: agent,
          approve,
          close: approval.dismiss,
          refresh: () => setRevision(n => n + 1),
          done: ({ edit }) => { if (edit && log) setChanges(sid, log(edit.path, edit.before, edit.after)); },
        } : undefined, undefined, setChatStage))
        : provider.store.chat(sid, model.value, provider.keyId, history, onText, step++ === 0, variant);
    const display = (reply: string) => {
      textSoFar = reply;
      setLastAssistantText(sid, reply);
    };
    const coordinated = root && provider.local && (!!resume || agent === "Orchestrator");
    const run = coordinated ? resume ? { id: resume.id, sid, at: resume.at, startedAt: resume.startedAt, title: resume.title } : { id: crypto.randomUUID(), sid, at: (blocksBySession[sid]?.length ?? 0) + 1, startedAt: Date.now(), title: requestTitle.slice(0, 100) } : null;
    const task = coordinated ? runTeam({
      root, model: model.id, workerModel: crew?.worker.id ?? model.id, spare: provider.spare, limits: provider.limitsOf(), resume: resume?.jobs, profile: provider.profile, profiles: provider.profiles, history, display,
      stopped: () => stopped.current,
      progress: state => { if (run) setRuns(prev => recordRun(prev, { ...run, ...state })); },
      approve: (name, action) => approval.ask(root, name, action, always(action)),
      automatic: action => held() && automatic(mode, "Build", action, root),
      changes: files => setChanges(sid, [...priorChanges.filter(old => !files.some(f => f.path === old.path)), ...files]),
      dismiss: approval.dismiss, refresh: () => setRevision(n => n + 1),
    }) : root && !provider.local ? runAgent({
      history, request, display, build: agent === "Build", ru: lang === "ru",
      stopped: () => stopped.current,
      approve,
      perform: async action => {
        const output = await invoke<string | null>("project_action", { root, action });
        if (action.tool === "write") setChanges(sid, log!(action.path, action.before ?? "", action.content));
        if (action.tool === "write" || action.tool === "run") setRevision(n => n + 1);
        return output;
      },
    }) : request(display);
    void task.then(result => {
      if (provider.local) provider.recordLocal(model.name, result);
      if (result === "ok") {
        if (!textSoFar) setLastAssistantText(sid, t("emptyResponse"));
      } else if (result === "interrupted") {
        setLastAssistantText(sid, [textSoFar, t("interruptedReply")].filter(Boolean).join("\n\n"));
      } else if (result === "cancelled") {
        setLastAssistantText(sid, [textSoFar, stopped.current || provider.local ? t("stoppedReply") : t("interruptedReply")].filter(Boolean).join("\n\n"));
      } else {
        const message = typeof result === "object"
          ? t(result.clientHint ? "clientLimit" : result.free ? "freeLimit" : "rateLimited") + " " + t(result.estimated ? "localPause" : "retryTime", {
            time: new Date(result.until).toLocaleString(lang === "ru" ? "ru-RU" : "en-US"),
          }) + (crew ? " " + t("teamLimit") : "")
          : provider.local && result === 429 ? t("profileRateLimit") + (crew ? " " + t("teamLimit") : "")
          : result === "engineTimeout" || result === "engineDisconnected" ? t(result) + " " + t("checkBeforeRetry")
          : result === "localError" ? t("localReplyError")
          : result === 403 ? t("deniedModel")
          : result === 401 ? t("invalidKey")
          : typeof result === "number" ? t("providerHttpError", { status: result }) : t("keysUnavailable");
        setLastAssistantText(sid, [textSoFar, message].filter(Boolean).join("\n"));
      }
    }).catch(() => setLastAssistantText(sid, t("interruptedReply"))).finally(() => {
      setChatStage(undefined);
      setWorking(false);
      workingSession.current = null;
    });
    return true;
  };

  const resumeRun = (id: string) => {
    const run = runs.find(r => r.id === id);
    const asked = run?.at ? blocks[run.at - 1] : undefined;
    if (run && asked?.type === "user" && run.at === blocks.length - 1) send(asked.text, withQuotes(asked.text, asked.quotes), run);
  };

  const newSession = () => {
    if (!activeProjectId) return createProject(t("chats"));
    const id = crypto.randomUUID();
    setProjects((ps) =>
      ps.map((p) =>
        p.id === activeProjectId
          ? { ...p, sessions: [...p.sessions, { id, title: t("newSession"), letter: "N" }] }
          : p,
      ),
    );
    selectChat(id);
  };

  const openSession = (project: ProjectItem, sessionId: string) => {
    setActiveProjectId(project.id);
    selectChat(sessionId);
  };

  const changeProjectStyle = (projectId: string, icon: ProjectIcon, color: string) => {
    setProjects((ps) =>
      ps.map((p) => (p.id === projectId ? { ...p, icon, dot: color } : p)),
    );
  };

  const renameSessionById = (pid: string, sid: string, title: string) => {
    setProjects((ps) =>
      ps.map((p) =>
        p.id !== pid
          ? p
          : { ...p, sessions: p.sessions.map((s) => (s.id === sid ? { ...s, title } : s)) },
      ),
    );
  };

  const renameActiveSession = (title: string) =>
    renameSessionById(activeProjectId, activeSessionId, title);

  const renameProject = (id: string, name: string) =>
    setProjects((ps) => ps.map((p) => (p.id === id ? { ...p, name } : p)));

  const archiveSession = (pid: string, sid: string, archived: boolean) => {
    if (archived && workingSession.current === sid) return;
    const target = projects.find(p => p.id === pid);
    if (!target) return;
    let sessions = target.sessions.map(s => s.id === sid ? { ...s, archived: archived || undefined } : s);
    const next = sessions.find(s => !s.archived);
    if (!next) sessions = [...sessions, { id: crypto.randomUUID(), title: t("newSession"), letter: "N" }];
    setProjects(ps => ps.map(p => p.id === pid ? { ...p, sessions } : p));
    if (archived && sid === activeSessionId) selectChat((next ?? sessions[sessions.length - 1]).id);
  };

  const newSessionInProject = (pid: string) => {
    if (!pid) return createProject(t("chats"));
    const id = crypto.randomUUID();
    setProjects((ps) =>
      ps.map((p) =>
        p.id === pid
          ? { ...p, sessions: [...p.sessions, { id, title: t("newSession"), letter: "N" }] }
          : p,
      ),
    );
    setActiveProjectId(pid);
    selectChat(id);
  };

  const clearSessionById = (sid: string) => {
    if (working && workingSession.current === sid) return;
    if (sid === activeSessionId) setAgentView(undefined);
    setProjects(ps => ps.map(p => ({ ...p, sessions: p.sessions.map(s => s.id === sid ? { ...s, permission: undefined } : s) })));
    updateQuotes([], sid);
    setRuns(prev => prev.filter(run => run.sid !== sid));
    if (provider.local && !working && sid === activeSessionId) stopLocal();
    setBlocksBySession((m) => {
      const next = { ...m };
      delete next[sid];
      return next;
    });
  };

  const clearActiveSession = () => clearSessionById(activeSessionId);

  const deleteSessionById = (pid: string, sid: string) => {
    if (working && workingSession.current === sid) return;
    updateQuotes([], sid);
    setRuns(prev => prev.filter(run => run.sid !== sid));
    const wasActive = sid === activeSessionId;
    if (wasActive && provider.local && !working) stopLocal();
    if (wasActive) setDraft("");
    setBlocksBySession((m) => {
      const next = { ...m };
      delete next[sid];
      return next;
    });
    setDrafts((m) => {
      const next = { ...m };
      delete next[sid];
      return next;
    });
    // Deleting the last chat must not drop the project and its folder.
    const next = projects.map(p => {
      if (p.id !== pid) return p;
      const sessions = p.sessions.filter(s => s.id !== sid);
      if (!sessions.length && p.root) sessions.push({ id: crypto.randomUUID(), title: t("newSession"), letter: "N" });
      return { ...p, sessions };
    }).filter(p => p.sessions.length);
    setProjects(next);
    if (wasActive) {
      const project = next.find(p => p.id === pid) ?? next[0];
      setActiveProjectId(project?.id ?? "");
      selectChat(project?.sessions[0]?.id ?? "unsaved");
    }
  };

  const removing = projects.find(p => p.id === removeId);
  const blocked = removing?.sessions.some(s => s.id === workingSession.current);
  const confirmRemoval = () => {
    if (!removing || blocked) return;
    const next = removeProject({projects, activeProjectId, activeSessionId, blocksBySession, drafts, quoteDrafts, runs}, removing.id);
    if (removing.id === activeProjectId) {
      if (provider.local && !working) stopLocal();
      setPanelOpen(false);
    }
    forgetFolder(removing.root);
    setProjects(next.projects);
    setActiveProjectId(next.activeProjectId);
    selectChat(next.activeSessionId);
    setBlocksBySession(next.blocksBySession);
    setDrafts(next.drafts);
    setQuoteDrafts(next.quoteDrafts ?? {});
    setRuns(next.runs);
    setRemoveId("");
  };
  const deleteActiveSession = () => deleteSessionById(activeProjectId, activeSessionId);

  const paletteCommands: PaletteCommand[] = [
    { label: t("newSession"), hint: "Ctrl+N", run: newSession },
    { label: t("settings"), hint: "Ctrl+,", run: () => setSettingsPage("general") },
    {
      label: sideOpen ? t("cmdHideSidebar") : t("cmdShowSidebar"),
      hint: "Ctrl+B",
      run: () => setSideOpen((v) => !v),
    },
    {
      label: panelOpen ? t("cmdHidePanel") : t("cmdShowPanel"),
      run: () => setPanelOpen((v) => !v),
    },
  ];

  const viewingAgent = !!viewed;
  // Shortcuts listed in Settings -> Shortcuts.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && viewingAgent && !settingsPage && !paletteOpen && !removal.current?.open &&
          !approval.pending.current && !e.defaultPrevented && !e.isComposing &&
          !(e.target instanceof HTMLInputElement) && !document.querySelector(".ctx-menu, .proj-menu-backdrop, .drop-menu, .meter-pop, dialog[open]")) {
        setAgentView(undefined);
        return;
      }
      if ((!e.ctrlKey && !e.metaKey) || e.isComposing || e.defaultPrevented) return;
      const k = e.key.toLowerCase();
      if (removal.current?.open || settingsPage || approval.pending.current) return;
      if (k === "p" || e.code === "KeyP") {
        e.preventDefault();
        setPaletteOpen((v) => !v);
      } else if (paletteOpen) {
        return;
      } else if (k === "b" || e.code === "KeyB") {
        e.preventDefault();
        setSideOpen((v) => !v);
      } else if (k === "n" || e.code === "KeyN") {
        e.preventDefault();
        newSession();
      } else if (e.code === "Comma") {
        e.preventDefault();
        setSettingsPage("general");
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [activeProjectId, lang, settingsPage, paletteOpen, viewingAgent]);

  return (
    <div
      className={`app${sideOpen ? "" : " no-side"}${compact ? " compact" : ""}${motion ? "" : " no-motion"}`}
    >
      <Titlebar onMenu={() => setPaletteOpen(true)} sideOpen={sideOpen} onToggleSide={() => setSideOpen((v) => !v)} />
      <Sidebar
        projects={projects}
        activeSessionId={activeSessionId}
        runs={runs} agentView={viewed ? agentView : undefined}
        onOpenAgent={(project, run, index) => { openSession(project, run.sid); openAgent(run.id, index); }}
        onArchive={archiveSession}
        onPin={id => setProjects(ps => ps.map(p => p.id === id ? {...p, pinned: !p.pinned} : p))}
        onPickFolder={isTauri() ? () => pickFolder() : undefined}
        onCreateProject={createProject}
        onNewSession={newSession}
        onOpenSession={openSession}
        onOpenSettings={() => setSettingsPage("general")}
        onProjectStyleChange={changeProjectStyle}
        onNewSessionInProject={newSessionInProject}
        onAssignFolder={isTauri() ? pickFolder : undefined}
        onRemoveProject={setRemoveId} onRenameProject={renameProject}
        onRenameSession={renameSessionById}
        onClearSession={clearSessionById}
        onDeleteSession={deleteSessionById}
      />

      <div className="card-wrap">
        <div className="card">
          <div className="card-flex">
            <div className="card-main">
              {!activeProject && <header className="session-head"><div className="head-right"><SessionMeters {...meters} /></div></header>}
              {activeProject && <SessionHeader key={"header-" + activeSessionId}
                project={activeProject}
                title={activeTitle}
                onReturn={viewed ? () => setAgentView(undefined) : undefined}
                working={working && workingSession.current === activeSessionId}
                meters={meters}
                panelOpen={panelOpen}
                onTogglePanel={() => setPanelOpen((v) => !v)}
                onRenameSession={renameActiveSession}
                onClearSession={clearActiveSession}
                onDeleteSession={deleteActiveSession}
                onProjectStyleChange={(icon, color) =>
                  changeProjectStyle(activeProject.id, icon, color)
                }
              />}

              {updates.banner}
              {folderError && <div className="update-banner" role="alert"><span>{folderError}</span>
                <button aria-label={t("close")} onClick={() => setFolderError("")}><X size={14}/></button></div>}
              {root && <div className="folder-status">
                <span className="project-path" title={root}>{root}</span>
                {restoring && <small role="status">{t("checking")}</small>}
                {!connected && !restoring && <button className="set-btn" onClick={() => pickFolder(activeProjectId)}>
                  {t("reopenFolder")}
                </button>}
                {connected && <button className="set-btn" onClick={() => setPanelOpen(v => !v)}>
                  {t("filesLabel")}
                </button>}
              </div>}
              {activeProject && !root && isTauri() && <div className="folder-status">
                <span className="project-path">{t("noFolder")}</span>
                <button className="set-btn" onClick={() => pickFolder(activeProjectId)}>{t("assignFolder")}</button>
              </div>}
              {archiveLimited && !saveFailed && <div className="update-banner" role="alert">
                {lang === "ru" ? "Мало места. Чаты сохранены, часть отчётов доступна только до перезапуска."
                  : "Storage is low. Chats were saved, but some reports will be lost on restart."}
              </div>}
              {saveFailed && <div className="update-banner" role="alert">
                {lang === "ru" ? "Не удалось сохранить чаты. Скопируйте важный текст перед перезапуском."
                  : "Chats could not be saved. Copy important text before restarting."}
              </div>}

              <Activity mode={viewed ? "hidden" : "visible"}>
                <MessageList key={activeSessionId} blocks={blocks}
                  onResume={working || !connected || !provider.team ? undefined : resumeRun}
                  runs={chatRuns} onOpenAgent={openAgent} onQuote={addQuote}
                  working={working && workingSession.current === activeSessionId}
                  startedAt={startedAt} autoScroll={autoScroll} />
              </Activity>
              {agentBlocks && viewed && agentView && <MessageList
                key={agentView.run + ":" + agentView.index} blocks={agentBlocks}
                onQuote={addQuote} quoteSource={viewed.title}
                working={viewed.status === "running"} startedAt={startedAt} autoScroll={autoScroll} />}
              {background && <button className="set-btn stop-agent" onClick={() => {
                if (workingSession.current) openSession(background, workingSession.current);
              }}>{t("activeChat")}</button>}
              {working && workingSession.current === activeSessionId && <button className="set-btn stop-agent" onClick={() => {
                stopped.current = true;
                approval.dismiss();
                if (provider.local) stopLocal();
                provider.store.stopChat();
              }}>{lang === "ru" ? "Остановить после текущей операции" : "Stop after current operation"}</button>}
              {connectionStage && <div role="status" className="engine-status">{t(connectionStage)}</div>}
              {viewed ? <div className="composer-wrap"><div className="composer-col agent-bar">
                <span><strong>{viewed.title}</strong><small>{[runLabels[viewed.status], viewed.model].filter(Boolean).join(" ")}</small></span>
                <button className="set-btn primary" onClick={() => setAgentView(undefined)}>{t("backToChat")}</button>
              </div></div> : null}
              <Activity mode={viewed ? "hidden" : "visible"}>
                <Composer
                  key={activeSessionId}
                  previous={counts.previous}
                  quotes={quoteDrafts[activeSessionId] ?? []} onQuotes={updateQuotes} focusQuote={focusQuote}
                  draft={drafts[activeSessionId] ?? ""}
                  setDraft={setDraft}
                  projectOpen={!!root}
                  access={access}
                  onAccessChange={chooseAccess}
                  agent={agent}
                  provider={provider}
                  busy={working || restoring || updates.installing}
                  openProviders={() => setSettingsPage("providers")}
                  variant={variant}
                  onAgentChange={setAgent}
                  onVariantChange={setVariant}
                  onSend={send}
                />
              </Activity>
            </div>

            {panelOpen && (
              <aside className="side-panel">
                <div className="sp-head">
                  <span className="sp-title">{t("sessionDetails")}</span>
                  <button type="button" className="x" onClick={() => setPanelOpen(false)} aria-label={t("closePanel")}>
                    <X size={14} />
                  </button>
                </div>
                {lastChanges && <ChangeList changes={lastChanges} />}
                {root && connected && <FileBrowser key={root} root={root} revision={revision} changes={lastChanges} />}
                {!connected && !restoring && isTauri() && <button className="set-btn panel-folder" onClick={() => pickFolder(activeProjectId || undefined)}>
                  {activeProject && !root ? t("assignFolder") : t("openFolder")}
                </button>}
              </aside>
            )}
          </div>
        </div>
      </div>

      {removing && <dialog className="remove-project" ref={removal} aria-labelledby="remove-title"
        onCancel={() => setRemoveId("")}>
        <h3 id="remove-title">{t("removeProject")} «{removing.name}»?</h3>
        <p>{blocked ? (lang === "ru" ? "Сначала остановите агента в этом проекте." : "Stop the agent in this project first.")
          : lang === "ru" ? "Из NeoVan будут удалены чаты, черновики и отчёты проекта. Папка и файлы останутся на диске."
          : "Project chats, drafts and reports will be removed from NeoVan. Files and folders will stay on disk."}</p>
        {removing.root && <code>{removing.root}</code>}
        <footer>
          <button className="set-btn" autoFocus onClick={() => setRemoveId("")}>{t("cancel")}</button>
          {!blocked && <button className="set-btn danger" onClick={confirmRemoval}>{t("removeProject")}</button>}
        </footer>
      </dialog>}
      {approval.dialog}
      {settingsPage && (
        <SettingsDialog
          themeMode={themeMode} light={light} onModeChange={setThemeMode}
          themeId={themeId}
          onThemeChange={setThemeId}
          initialPage={settingsPage}
          checkForUpdates={updates.checkForUpdates}
          provider={provider}
          variant={variant}
          onVariantChange={setVariant}
          projects={projects}
          onCreateProject={createProject}
          onPickFolder={isTauri() ? () => pickFolder() : undefined}
          onOpenProject={p => { openSession(p, p.sessions[0].id); setSettingsPage(null); }}
          onAssignFolder={isTauri() ? pickFolder : undefined}
          onRemoveProject={setRemoveId} onRenameProject={renameProject}
          autoScroll={autoScroll}
          onAutoScrollChange={setAutoScroll}
          fontSize={fontSize}
          onFontSizeChange={setFontSize}
          compact={compact}
          onCompactChange={setCompact}
          motion={motion}
          onMotionChange={setMotion}
          sidebarOn={sideOpen}
          onSidebarChange={setSideOpen}
          onClose={() => setSettingsPage(null)}
        />
      )}

      {paletteOpen && (
        <CommandPalette commands={paletteCommands} onClose={() => setPaletteOpen(false)} />
      )}
    </div>
  );
}

export default function App() {
  return (
    <LanguageProvider>
      <Shell />
    </LanguageProvider>
  );
}
