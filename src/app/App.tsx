import { invoke } from "@tauri-apps/api/core";
import { isTauri } from "./updates";
import { type EngineStage, forgetCursor, LEAD_SLOTS, localChat, type Step, stopLocal, SUGGESTION_SLOT, wholePrompt } from "./localOpenCode";
import { runTeam, stopTeam, waitForLimit } from "./team";
import { decideMode } from "./automode";
import { type AppCommand, type CustomCommand, expand as expandWith, loadCommands } from "./commands";
import { getCurrentWindow, UserAttentionType } from "@tauri-apps/api/window";
import { asFile, type AttachedFile, FILES_ROOM, imageDataUrl, imageFile, resentPrompt, toImagePart } from "./attachments";
import { filesIn, filesOf, filesReady, keepFiles, loadFiles, pruneFiles } from "./fileStore";
import { drafting, pruneDraftFiles } from "./draftStore";
import { loadQueue, pruneQueue, type Queue, releaseQueue, restoredQueue, saveQueue } from "./queueStore";
import type { ImagePart } from "./protocols";
import { useRunLabels } from "../components/chat/RunCard";
import { SessionMeters } from "../components/layout/SessionMeters";
import { ChangeList } from "../components/chat/Changes";
import { automatic, chatGrant, sensitive, type PermissionMode } from "./access";
import { projectRules, runAgent, type Approval } from "./agent";
import { openModal } from "../components/ui/modal";
import { useApproval, FileBrowser } from "./ProjectTools";
import { Activity, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { X } from "lucide-react";
import Titlebar from "../components/layout/Titlebar";
import Sidebar from "../components/layout/Sidebar";
import SessionHeader from "../components/layout/SessionHeader";
import MessageList from "../components/chat/MessageList";
import Composer from "../components/chat/Composer";
import SettingsDialog, { type PageId } from "../components/settings/SettingsDialog";
import { plainName, effortOptions, sourceName } from "./provider";
import { readRefusal } from "./refusal";
import { describe, record as trace } from "./diagnostics";
import { saveFile } from "./copyText";
import { chatMarkdown, exportName } from "./exportChat";
import { CommandPalette, type PaletteCommand } from "../components/CommandPalette";
import { keepBroken } from "./brokenStore";
import { limitedUntil, profileCandidates, modelBack, rotationOrder, withCandidates } from "./fallback";
import { DEFAULT_THEME_ID, THEMES } from "../themes/themes";
import { useUpdates } from "./useUpdates";
import "./workspace.css";
import { loadSkills, merged, personalCommands, type PersonalSkill } from "./skills";
import { afterRun, damagedTasks, due, edited, oldChats, readTasks, taskAccess, type Task, TASKS_KEY } from "./schedule";
import { branchAt, damaged, onlyChats, raiseQueued, readyQueues, removeProject, recordRun, removeQueued, restoreWorkspace, saveWorkspace, chatSearchText, SESSION_KEY, type TeamRun } from "./sessions";
import { useProvider } from "./useProvider";
import { turnModel } from "./codexModels";
import { codexAccessHelp, codexChat, codexFullTitle, codexLabels, codexProblem, forgetCodexThread, stopCodex, useCodex } from "./codex";
import { applyProposals, codexOrder, runCodexTeam, type Proposal } from "./codexTeam";
import { joinChanges, snapshots, type CodexEdit } from "./codexEdits";
import { withQuotes, type Quote } from "./quotes";
import type { ChatMessage } from "./protocols";
import type { Block, ProjectIcon, ProjectItem } from "../types";
import { LanguageProvider, newTitles, useLang } from "./i18n";
import { changeLog, diffFile, type FileChange, relative } from "./diff";
import { fileProblem, freeModel, hostProfile, place, serverFailure, serverProblem } from "./remote";
import { ServerDialog } from "../components/project/ServerDialog";
import { ServerHealth } from "../components/project/ServerHealth";
import { healthPrompt } from "./health";
import { CheckDialog } from "../components/project/CheckDialog";
import { REPAIRS, repairPrompt } from "./check";
import { runCheck } from "./checkRun";
import { reviewPrompt } from "./review";
import { reviewerFor } from "./ratings";
import { applyUndo, recorder } from "./undo";
import type { Question } from "./questions";
import { carrier, limitStep, recentImages } from "./carry";
import { type Away, AWAY_HOURS, type AwayPart, awayReply } from "./away";
import type { Outcome } from "./providerStore";
import { copiesHeld, holdCopies, remember } from "./prefs";
import { GitPanel } from "../components/chat/GitPanel";
import { loadUndo, pruneUndo, saveUndo } from "./undoStore";
import { keepJournal, pruneJournals, saveJournal } from "./journalStore";
import { keepShot, pruneShots } from "./shotStore";
import { ending } from "./journal";
import { forgotten, memoryText, readMemory } from "./memory";

const THEME_KEY = "neovan-theme";
const AUTOSCROLL_KEY = "neovan-autoscroll";
const FONT_SIZE_KEY = "neovan-font-size";
const COMPACT_KEY = "neovan-compact";
const MOTION_KEY = "neovan-motion";
function loadBool(key: string, fallback: boolean): boolean {
  const v = localStorage.getItem(key);
  return v === null ? fallback : v === "1";
}

function cleanSuggestion(raw: string): string {
  const line = raw.split(/\r?\n/).map(s => s.trim()).find(Boolean) ?? "";
  return line
    .replace(/^(suggestion|подсказка|next message|следующее сообщение)\s*:\s*/i, "")
    .replace(/^["'«»„“”`]+|["'«»„“”`]+$/g, "")
    .replace(/^[-*]\s+/, "")
    .trim()
    .slice(0, 160)
    .trim();
}

// The chat a message goes to, with everything that depends on its project.
interface Place {
  sid: string;
  projectId: string;
  root?: string;
  connected: boolean;
  access: PermissionMode;
  custom: CustomCommand[];
  // Set when another model checks the last reply. It only reads.
  reviewer?: NonNullable<ReturnType<typeof useProvider>["selected"]>;
  // How many repairs after a failed check led here.
  repairs?: number;
  // Hours the task may take on its server without this computer.
  away?: number;
}

// What can be called with a slash: commands and skills of the project, and the user's own skills.
async function loadCustom(root?: string): Promise<CustomCommand[]> {
  // Every look at a server is a login of its own, so there they go one after another.
  let last: Promise<unknown> = Promise.resolve();
  const read = (action: { tool: "list" | "read"; path: string }) => {
    const look = () => invoke<string | null>("project_action", { root, action });
    if (!place(root)) return look();
    const next = last.then(look, look);
    last = next;
    return next;
  };
  const [commands, skills, own] = await Promise.all([
    root ? loadCommands(read).catch(() => []) : [],
    root ? loadSkills(read).catch(() => []) : [],
    isTauri() ? invoke<PersonalSkill[]>("skills_list").then(personalCommands).catch(() => []) : [],
  ]);
  return merged(commands, skills, own);
}

// Flashes the taskbar button when the user is in another window. In the tray there is no button,
// so the window comes back minimized: a question of the agent must not wait unseen.
function callUser() {
  if (!isTauri() || document.hasFocus()) return;
  const win = getCurrentWindow();
  void win.isVisible().then(shown => shown ? undefined : win.minimize().then(() => win.show()))
    .then(() => win.requestUserAttention(UserAttentionType.Informational)).catch(() => {});
}

function Shell() {
  const { t, lang } = useLang();
  const [sideOpen, setSideOpen] = useState(() => loadBool("neovan-sidebar", true));
  useEffect(() => { remember("neovan-sidebar", sideOpen ? "1" : "0"); }, [sideOpen]);
  const [panelOpen, setPanelOpen] = useState(false);
  const [gitOpen, setGitOpen] = useState(false);
  const [settingsPage, setSettingsPage] = useState<PageId | null>(null);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [autoScroll, setAutoScroll] = useState(() => loadBool(AUTOSCROLL_KEY, true));
  const [compact, setCompact] = useState(() => loadBool(COMPACT_KEY, false));
  const [motion, setMotion] = useState(() => loadBool(MOTION_KEY, true));
  // Windows asks programs for less motion. That wins over the switch.
  const [calm, setCalm] = useState(() => window.matchMedia("(prefers-reduced-motion: reduce)").matches);
  useEffect(() => {
    const query = window.matchMedia("(prefers-reduced-motion: reduce)");
    const update = () => setCalm(query.matches);
    query.addEventListener("change", update);
    return () => query.removeEventListener("change", update);
  }, []);
  const [fontSize, setFontSize] = useState(() => {
    const v = Number(localStorage.getItem(FONT_SIZE_KEY));
    return Number.isInteger(v) && v >= 13 && v <= 16 ? v : 15;
  });
  const [initial] = useState(() => restoreWorkspace(localStorage.getItem(SESSION_KEY)));
  // Read before the first save replaces it.
  const [broken, setBroken] = useState(() => { const raw = localStorage.getItem(SESSION_KEY); if (damaged(raw)) { holdCopies(); return raw!; } return ""; });
  // Files, drafts and undo copies of chats that did not come back are kept for a while.
  const [held] = useState(() => !!broken || copiesHeld());
  useEffect(() => { if (broken) void keepBroken(broken).catch(() => {}); }, [broken]);
  const [removeId, setRemoveId] = useState("");
  const removal = useRef<HTMLDialogElement>(null);
  useEffect(() => { if (removeId) return openModal(removal.current); }, [removeId]);
  const [projects, setProjects] = useState(initial.projects);
  const [activeProjectId, setActiveProjectId] = useState(initial.activeProjectId);
  const [activeSessionId, setSessionId] = useState(initial.activeSessionId);
  const [agentView, setAgentView] = useState<{ run: string; index: number }>();
  const [suggestions, setSuggestions] = useState<Record<string, string>>({});
  const suggestionEpoch = useRef(new Map<string, number>());
  // A local hint request is still running on the reserved suggestion pool.
  const suggestionLive = useRef(false);
  const clearSuggestion = (sid: string) => {
    stopCodex(codexRuns.current, sid + ":suggestion");
    if (suggestionLive.current) {
      suggestionLive.current = false;
      stopLocal(undefined, SUGGESTION_SLOT);
    }
    suggestionEpoch.current.set(sid, (suggestionEpoch.current.get(sid) ?? 0) + 1);
    setSuggestions(prev => {
      if (!(sid in prev)) return prev;
      const next = { ...prev };
      delete next[sid];
      return next;
    });
  };
  // Selecting a parent also leaves its agent when the session ID stays the same.
  const selectChat = (id: string) => {
    clearSuggestion(activeSessionId);
    clearSuggestion(id);
    setSessionId(id);
    setAgentView(undefined);
  };
  const [blocksBySession, setBlocksBySession] = useState(initial.blocksBySession);
  const [drafts, setDrafts] = useState(initial.drafts);
  const draftsRef = useRef(drafts);
  draftsRef.current = drafts;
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
  // Work state is per chat: several chats may generate at once (up to LEAD_SLOTS
  // native lead pools, each with agents of its own for Orchestrator), each stops only itself.
  const stoppedSessions = useRef(new Set<string>());
  const workingRef = useRef(new Set<string>());
  const leadSlots = useRef(new Map<string, number>());
  const teamSessions = useRef(new Set<string>());
  const codexRuns = useRef(new Map<string, string>());
  // Web access and server tools allowed for one chat, until the app closes.
  const chatGrants = useRef(new Set<string>());
  const [steps, setSteps] = useState<Record<string, Step>>({});
  const [custom, setCustom] = useState<CustomCommand[]>([]);
  const expand = (text: string) => expandWith(text, custom);
  const approval = useApproval();
  const asking = !!approval.dialog;
  useEffect(() => { if (asking) callUser(); }, [asking]);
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
    if (isTauri()) void invoke("forget_project", { root }).catch(e => setFolderError(trouble(e)));
  };
  const trouble = (e: unknown) => { const known = serverProblem(e) ?? fileProblem(e); return known ? t(known) : String(e); };
  // Choosing a folder on a server. The target is the project that gets it, if there is one.
  const [server, setServer] = useState<{ target?: string; start?: string }>();
  const reconnect = async (target: string, root: string) => {
    if (picking.current) return;
    picking.current = true;
    setFolderError("");
    try {
      if (await invoke<boolean>("restore_project", { root })) {
        setGranted(paths => paths.includes(root) ? paths : [...paths, root]);
        setRevision(n => n + 1);
      } else setServer({ target, start: root });
    } catch (e) { setFolderError(trouble(e)); }
    finally { picking.current = false; }
  };
  const pickFolder = async (target?: string, picked?: string) => {
    if (picking.current) return;
    const busyProject = target ? projects.find(p => p.id === target) : undefined;
    if (busyProject?.sessions.some(s => workingRef.current.has(s.id))) {
      setSettingsPage(null);
      setFolderError(t("folderWait"));
      return;
    }
    picking.current = true;
    setFolderError("");
    try {
      const root = picked ?? await invoke<string | null>("pick_project");
      if (!root) return;
      const project = projects.find(p => p.root === root);
      if (target) {
        const current = projects.find(p => p.id === target);
        if (!current || current.sessions.some(s => workingRef.current.has(s.id))) return;
        setSettingsPage(null);
        if (project && project.id !== target) {
          setFolderError(t("folderAssigned", { name: project.name }));
          return;
        }
        if (current.root !== root) {
          forgetFolder(current.root);
          // This project's chats are idle (checked above); other chats keep running.
          if (current.root) forgetCursor(scope => scope[3] === current.root);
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
    } catch (e) { setSettingsPage(null); setFolderError(trouble(e)); }
    finally { picking.current = false; }
  };
  const setDraft = (value: string) => {
    // Any real input (typing, or Tab accepting the ghost hint) drops the hint.
    clearSuggestion(activeSessionId);
    if (value && !activeProjectId) createProject(t("chats"), activeSessionId);
    setDrafts(previous => {
      const next = { ...previous };
      if (value) next[activeSessionId] = value;
      else delete next[activeSessionId];
      return next;
    });
  };
  // Messages submitted while a chat works, sent in order when its reply ends.
  const [queued, setQueued] = useState<Queue>({});
  const queuedRef = useRef(queued);
  queuedRef.current = queued;
  // Files of drafts and waiting messages that could not be written to this device.
  const [unsaved, setUnsaved] = useState(false);
  const savedQueue = useRef(queued);
  useEffect(() => {
    if (savedQueue.current === queued) return;
    void saveQueue(savedQueue.current, queued).then(ok => { if (!ok) setUnsaved(true); });
    savedQueue.current = queued;
  }, [queued]);
  useEffect(() => {
    const chats = new Set(initial.projects.flatMap(p => p.sessions.map(s => s.id)));
    let active = true;
    void loadQueue().then(saved => { if (active && saved.length) setQueued(now => restoredQueue(saved, now, chats)); });
    return () => { active = false; };
  }, []);
  const [runs, setRuns] = useState(initial.runs);
  const savedRuns = useRef(runs);
  const savedAt = useRef(0);
  const [archiveLimited, setArchiveLimited] = useState(false);
  const chatRuns = useMemo(() => runs.filter(run => run.sid === activeSessionId), [runs, activeSessionId]);
  // An agent of a run opened as its own chat.
  const viewed = agentView && chatRuns.find(run => run.id === agentView.run)?.jobs[agentView.index];
  const openAgent = useCallback((run: string, index: number) => setAgentView({ run, index }), []);
  const [workingSessions, setWorkingSessions] = useState<string[]>([]);
  // A chat that works on a server without this computer does not hold up updates or accounts.
  const awayRuns = Object.entries(blocksBySession).flatMap(([sid, all]) => all.flatMap(b => b.type === "assistant" && b.away ? [{ sid, away: b.away }] : []));
  const working = workingSessions.some(sid => !awayRuns.some(a => a.sid === sid));
  const provider = useProvider(working);
  const codex = useCodex();
  const useCodexEngine = codex.engine === "codex";
  const codexSignedOut = useCodexEngine && codex.account?.signedIn === false;
  const readyEngine = useCodexEngine ? !!codex.profile && !codexSignedOut : !!provider.selected?.ready;
  useEffect(() => { if (isTauri()) void invoke("tray_words", { open: t("trayOpen"), quit: t("trayQuit") }).catch(() => {}); }, [lang]);
  const [stages, setStages] = useState<Record<string, EngineStage>>({});
  const [starts, setStarts] = useState<Record<string, number>>({});
  const [effort, setVariant] = useState(() => localStorage.getItem("neovan-effort") ?? "Auto");
  // A hint is one more request after every reply. For a paid model it starts only when switched on.
  const [hintChoice, setHintChoice] = useState(() => { const v = localStorage.getItem("neovan-hints"); return v === null ? undefined : v === "1"; });
  const hints = useCodexEngine ? hintChoice ?? false : (hintChoice ?? (!!provider.selected && (provider.local ? provider.selected.free !== false : freeModel(provider.selected.provider + "/" + provider.selected.id))));
  const variant = effortOptions(provider.selected).includes(effort) ? effort : "Auto";
  useEffect(() => { remember("neovan-effort", effort); }, [effort]);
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
  const updates = useUpdates(lang, working);
  const connectionStage = (useCodexEngine ? undefined : provider.engineStage) ?? stages[activeSessionId];

  useEffect(() => {
    const save = () => {
      try {
        const all = { projects, activeProjectId, activeSessionId, blocksBySession, drafts, quoteDrafts, runs };
        const kept = saveWorkspace(all, localStorage);
        // Keep the live panel usable even when the browser cannot persist all reports.
        savedRuns.current = runs;
        savedAt.current = Date.now();
        setArchiveLimited(kept !== all);
        setSaveFailed(false);
      } catch {
        savedAt.current = Date.now();
        setSaveFailed(true);
      }
    };
    if (savedRuns.current !== runs || (!working && !drafts[activeSessionId] && !quoteDrafts[activeSessionId]?.length)) return save();
    // Avoid serializing the whole history on every streamed token, but never wait longer than some seconds.
    const timer = window.setTimeout(save, Math.max(0, Math.min(250, savedAt.current + 5000 - Date.now())));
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
    remember("neovan-theme-mode", themeMode);
    remember(THEME_KEY, themeId);
  }, [themeId, themeMode, light]);

  useEffect(() => {
    remember(AUTOSCROLL_KEY, autoScroll ? "1" : "0");
  }, [autoScroll]);

  useEffect(() => {
    remember(COMPACT_KEY, compact ? "1" : "0");
  }, [compact]);

  useEffect(() => {
    remember(MOTION_KEY, motion ? "1" : "0");
  }, [motion]);

  useEffect(() => {
    remember(FONT_SIZE_KEY, String(fontSize));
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
  const connected = !!root && granted.includes(root);
  const restoring = !!root && isTauri() && !connected && checkedRoot !== root;
  // Check only the visible project. A slow or disconnected drive must not block other chats.
  useEffect(() => {
    if (!root || !restoring) return;
    let active = true;
    void invoke<boolean>("restore_project", {root}).then(ok => {
      if (active && ok === true) setGranted(paths => paths.includes(root) ? paths : [...paths,root]);
    }).catch(e => {
      if (active) setFolderError(trouble(e));
    }).finally(() => {
      if (active) setCheckedRoot(root);
    });
    return () => { active = false; };
  }, [root, restoring]);
  // Access belongs to the chat and its folder. Changing the model keeps it.
  const accessOf = (project: ProjectItem | undefined, sid: string): PermissionMode => {
    const saved = project?.sessions.find(s => s.id === sid)?.permission;
    return saved?.scope === JSON.stringify([project?.root, useCodexEngine ? "codex" : provider.local]) && (saved.mode === "edits" || saved.mode === "autoaccept") ? saved.mode : "prompt";
  };
  const access = accessOf(activeProject, activeSessionId);
  const chooseAccess = (mode: PermissionMode, sid = activeSessionId) => {
    setProjects(ps => ps.map(p => !p.sessions.some(s => s.id === sid) ? p : { ...p,
      sessions: p.sessions.map(s => s.id !== sid ? s : { ...s,
        permission: mode === "prompt" ? undefined : {scope: JSON.stringify([p.root, useCodexEngine ? "codex" : provider.local]), mode} })
    }));
  };
  // Codex takes seconds to start, so it starts while the user is still writing.
  const { warm } = codex;
  const warmRoot = place(root) || (root && !granted.includes(root)) ? undefined : root ?? "";
  useEffect(() => {
    if (!useCodexEngine || !readyEngine || warmRoot === undefined) return;
    const timer = window.setTimeout(() => warm(warmRoot, warmRoot ? access : "inspect"), 400);
    return () => window.clearTimeout(timer);
  }, [useCodexEngine, readyEngine, warmRoot, access, warm]);
  // Full access on a server reaches everything there, so it is confirmed for every chat.
  const [fullFor, setFullFor] = useState("");
  const fullDialog = useRef<HTMLDialogElement>(null);
  useEffect(() => { if (fullFor) return openModal(fullDialog.current); }, [fullFor]);
  useEffect(() => { setFullFor(""); setAwayAsk(false); }, [activeSessionId]);
  // Sending one message as a task that goes on without this computer. Asked and confirmed for each one.
  const [awayAsk, setAwayAsk] = useState(false);
  const [awayHours, setAwayHours] = useState(3);
  const [awayNext, setAwayNext] = useState<Record<string, number>>({});
  const awayDialog = useRef<HTMLDialogElement>(null);
  useEffect(() => { if (awayAsk) awayDialog.current?.showModal(); }, [awayAsk]);
  const setAway = (hours?: number) => setAwayNext(prev => { const next = { ...prev }; if (hours) next[activeSessionId] = hours; else delete next[activeSessionId]; return next; });
  const askAccess = (mode: PermissionMode) => {
    if (mode === "autoaccept" && access !== mode && (place(root) || useCodexEngine)) setFullFor(activeSessionId);
    else chooseAccess(mode);
  };
  // A run keeps the access it started with, even while another chat is open.
  const grantedNow = useRef(granted);
  useEffect(() => { grantedNow.current = granted; }, [granted]);
  const activeTitle =
    activeProject?.sessions.find((s) => s.id === activeSessionId)?.title ?? t("sessionFallback");
  const blocks = blocksBySession[activeSessionId] ?? [];
  // The message box names the model that really answers, and says when the chosen one cannot.
  const newest = workingSessions.includes(activeSessionId) ? blocks[blocks.length - 1] : undefined;
  const answering = newest?.type === "assistant" && newest.by && newest.swap ? { name: newest.by, why: newest.swap } : undefined;
  const limitHost = place(root)?.host;
  const limitUntil = useCodexEngine ? codex.limits[codex.profile] > Date.now() ? codex.limits[codex.profile] : undefined : provider.local && provider.selected ? modelBack(provider.limitsOf(), provider.selected.id,
    limitHost ? [hostProfile(limitHost)] : rotationOrder(provider.profile, provider.profiles)) : undefined;

  const runLabels = useRunLabels();
  const agentBlocks = useMemo<Block[] | undefined>(() => viewed && [
    { type: "user", text: viewed.task },
    { type: "assistant", text: viewed.log || viewed.report || "", changes: viewed.changes },
  ], [viewed]);
  const lastChanges = useMemo(() => viewed ? viewed.changes : blocks.reduce<FileChange[] | undefined>((found, b) =>
    b.type === "assistant" && b.changes?.length ? b.changes : found, undefined), [blocks, viewed]);

  // Rough context estimate: ~4 chars per token (label only, not a bill).
  const counts = useMemo(() => {
    let total = 0, user = 0;
    const history: string[] = [];
    for (const block of agentBlocks ?? blocks) {
      if (block.type === "user") {
        const size = withQuotes(block.text, block.quotes).length;
        total += size;
        user += size;
        if (block.text) history.push(block.text);
      } else if ("text" in block) total += block.text.length;
    }
    return {tokens: Math.round(total / 4), userTokens: Math.round(user / 4), history};
  }, [blocks, agentBlocks]);
  // Searchable text per chat so the sidebar search finds a chat by what was
  // said in it, not only by its title.
  const searchText = useMemo(() => {
    const map: Record<string, string> = {};
    for (const [sid, list] of Object.entries(blocksBySession)) map[sid] = chatSearchText(list);
    return map;
  }, [blocksBySession]);
  const meters = {
    provider, userTokens: counts.userTokens, tokens: counts.tokens,
    messages: (agentBlocks ?? blocks).length,
    modelName: viewed ? viewed.model ?? t("agentsLabel") : useCodexEngine ? codex.model?.name ?? "Codex" : provider.selected?.name,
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

  const noteGone = (asked: Block) => {
    if (asked.type === "user" && asked.files && asked.attached && !filesOf(asked.attached)) setFolderError(t("filesGone", { names: asked.files.join(", ") }));
  };
  const patchReply = (sid: string, at: number, patch: Partial<Extract<Block, { type: "assistant" }>>) => setBlocksBySession(m => {
    const block = m[sid]?.[at];
    if (block?.type !== "assistant") return m;
    return { ...m, [sid]: m[sid].map((b, i) => i === at ? { ...block, ...patch } : b) };
  });

  const attachedIds = filesIn(blocksBySession[activeSessionId]).join("\n");
  useEffect(() => { if (attachedIds) void loadFiles(attachedIds.split("\n")); }, [attachedIds]);
  // Copies of deleted chats must not outlive them.
  const sessionIds = projects.flatMap(p => p.sessions.map(s => s.id)).join("\n");
  useEffect(() => { 
    const ids = new Set(sessionIds.split("\n"));
    if (!held) for (const prune of [pruneUndo, pruneJournals, pruneFiles, pruneShots, pruneDraftFiles, pruneQueue]) void prune(ids).catch(() => {});
    // What is kept in memory for a chat goes away with it too.
    setQueued(prev => onlyChats(prev, ids));
    setSuggestions(prev => onlyChats(prev, ids));
    setSteps(prev => onlyChats(prev, ids));
    setStages(prev => onlyChats(prev, ids));
    setStarts(prev => onlyChats(prev, ids));
    setAwayNext(prev => onlyChats(prev, ids));
  }, [sessionIds]);

  // Puts the files of one reply back, or the edits again if they are undone. Returns a problem to show.
  const undoReply = async (at: number): Promise<string | undefined> => {
    const sid = activeSessionId, block = blocksBySession[sid]?.[at];
    if (!root || block?.type !== "assistant" || !block.undo) return;
    const record = await loadUndo(block.undo).catch(() => undefined);
    const skipped = record?.files.filter(f => f.blocked).map(f => f.path) ?? [];
    if (!record || skipped.length === record.files.length) return t("undoMissing");
    const result = await applyUndo(record.files, action => invoke<string | null>("project_action", { root, action }), !!block.undone);
    setRevision(n => n + 1);
    if (!result.ok) return result.conflicts ? t("undoConflict", { files: result.conflicts.join(", ") })
      : t("undoFailed", { error: result.error ?? "" });
    patchReply(sid, at, { undone: !block.undone });
    // The live engine session still believes in the old files. The next message starts from the history.
    forgetCursor(scope => scope[2] === sid);
    forgetCodexThread(sid);
    return skipped.length ? t("undoSkipped", { files: skipped.join(", ") }) : undefined;
  };

  const setChanges = (sid: string, changes: FileChange[]) => setBlocksBySession(m => {
    const arr = [...(m[sid] ?? [])];
    const last = arr[arr.length - 1];
    if (last?.type !== "assistant") return m;
    arr[arr.length - 1] = { ...last, changes };
    return { ...m, [sid]: arr };
  });

  // Ask the session model for a short next user message. Kept out of chat history.
  const suggestNext = (sid: string, model: { id: string; value: string }, history: ChatMessage[], reply: string) => {
    // A queued message already answers the turn; a hint would only burn a request.
    if (queuedRef.current[sid]?.length || draftsRef.current[sid]) return;
    clearSuggestion(sid);
    const token = suggestionEpoch.current.get(sid);
    const stopped = () => suggestionEpoch.current.get(sid) !== token;
    const recent: ChatMessage[] = history
      .filter(m => m.role !== "system")
      .slice(-6)
      .map(m => ({ role: m.role, content: m.content.slice(-2000) }));
    if (reply.trim()) recent.push({ role: "assistant", content: reply.slice(-2000) });
    const ask: ChatMessage[] = [
      { role: "system", content: "Suggest the next message the user would likely send in this conversation. Reply with ONLY that short message (at most 12 words), in the same language as the conversation. No quotes, labels, or explanations." },
      ...recent,
      { role: "user", content: "Write only the suggested next user message." },
    ];
    let out = "";
    const display = (value: string) => { if (!stopped()) out = value; };
    const target = sid + ":suggestion";
    const finish = (outcome: unknown) => {
      if (!stopped()) suggestionLive.current = false;
      if (outcome !== "ok" || stopped() || draftsRef.current[sid]) return;
      const text = cleanSuggestion(out);
      if (text) setSuggestions(prev => ({ ...prev, [sid]: text }));
    };
    if (useCodexEngine) {
      if ((codex.limitsOf().get(codex.profile) ?? 0) > Date.now()) return;
      void codexChat({ sid: target, root: root ?? "", profile: codex.profile, cliPath: codex.cliPath, scope: "hint", persist: false,
        ...turnModel(codex.models, codex.model?.id ?? "", "low"), mode: "inspect", runs: codexRuns.current, stopped, display, approve: async () => false,
        prompt: "", freshPrompt: ask.map(m => m.role + ": " + m.content).join("\n"), fresh: true }).then(finish).catch(() => {});
    } else if (provider.local) {
      // Dedicated hint pool (slot, not a worker): workers reject project-less
      // prompts, and chat slots must stay free for the next real message.
      suggestionLive.current = true;
      void localChat(model.id, ask, display, stopped, provider.profile, target, undefined, undefined, undefined, SUGGESTION_SLOT)
        .then(finish)
        .catch(() => { if (!stopped()) suggestionLive.current = false; });
    } else {
      void provider.store.chat(target, model.value, provider.keyId, ask, display, false, variant)
        .then(finish)
        .catch(() => {});
    }
  };

  // Tasks that go on at a server while this computer is off.
  const blocksNow = useRef(blocksBySession);
  blocksNow.current = blocksBySession;
  const awayOf = (sid: string, run?: string) => {
    const all = blocksNow.current[sid] ?? [];
    for (let at = all.length - 1; at >= 0; at--) {
      const block = all[at];
      if (block.type === "assistant" && block.away && (!run || block.away.run === run)) return { at, away: block.away };
    }
  };
  const modelName = useRef((id: string) => id);
  modelName.current = id => plainName(provider.models.find(m => m.id === id)?.name ?? id);
  const followed = useRef(new Set<string>());
  const release = (sid: string) => {
    setSteps(prev => { const next = { ...prev }; delete next[sid]; return next; });
    workingRef.current.delete(sid);
    setWorkingSessions(prev => prev.filter(id => id !== sid));
  };
  // Reads what the server wrote down until the task is over, also after a restart of the app.
  const follow = async (sid: string, { run, root, at, hours, model }: Away) => {
    if (followed.current.has(run)) return;
    followed.current.add(run);
    workingRef.current.add(sid);
    setWorkingSessions(prev => prev.includes(sid) ? prev : [...prev, sid]);
    setStarts(prev => ({ ...prev, [sid]: at }));
    const pause = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
    const clock = (until: number) => new Date(until).toLocaleTimeString(lang, { hour: "2-digit", minute: "2-digit" });
    const patch = (change: Parameters<typeof patchReply>[2]) => { const now = awayOf(sid, run); if (now) patchReply(sid, now.at, change); };
    const reply = awayReply(root, until => t("journalLimitUntil", { time: clock(until) }));
    const finish = (note: string) => {
      const text = [reply.state.text.trimEnd(), note].filter(Boolean).join("\n\n");
      patch({ text: text || t("emptyResponse"), away: undefined });
      callUser();
    };
    let from = 0, halted = false;
    try {
      while (true) {
        const now = awayOf(sid, run);
        if (!now) { void invoke("away_stop", { root, run }).catch(() => {}); return; }
        let part: AwayPart;
        try {
          if (now.away.stop && !halted) { await invoke("away_stop", { root, run }); halted = true; }
          part = await invoke<AwayPart>("away_read", { root, run, from });
        } catch (error) {
          if (error === "away_gone") { finish(t("awayGone")); return; }
          // After a start of the app the access to the folder is not back yet.
          const back = serverFailure(error) ? undefined : await invoke<boolean>("restore_project", { root }).catch(() => undefined);
          if (back === false) { setFolderError(t("awayNoFolder")); return; }
          if (!back) setSteps(prev => ({ ...prev, [sid]: { kind: "away", text: "" } }));
          await pause(back ? 1000 : 15_000);
          continue;
        }
        from = part.next;
        const { text, model: answers, limits, step, wait, changes, files, end, journal } = reply.add(part.lines);
        if (part.lines) {
          const until = limits.get(model), other = answers && answers !== model;
          patch({ text, changes, by: other ? modelName.current(answers) : undefined, swap: !other ? undefined
            : until && until > Date.now() ? t("swapLimit", { model: modelName.current(answers), chosen: modelName.current(model), time: clock(until) })
            : t("swapOther", { model: modelName.current(answers), chosen: modelName.current(model) }) });
          if (journal) void saveJournal(run, sid, journal).catch(() => {});
          if (part.lines.includes('"finished"')) setRevision(n => n + 1);
          if (files.length) await saveUndo({ id: run, sid, at, files }).then(() => patch({ undo: run })).catch(() => {});
        }
        if (!now.away.on) { const newest = awayOf(sid, run); if (newest) patch({ away: { ...newest.away, on: true } }); }
        const shown = step ?? (wait && wait > Date.now() ? limitStep(wait, lang) : undefined);
        setSteps(prev => { const next = { ...prev }; if (shown) next[sid] = shown; else delete next[sid]; return next; });
        if (end || (!part.alive && !part.lines)) {
          finish(end === "ok" ? "" : end === "stopped" ? t("stoppedReply") : end === "time" ? t("awayTime", { hours }) : end === "limit" ? t("awayLimit")
            : serverFailure(end) ? trouble(end) : end === "refused" ? t("awayRefused") : end ? t("awayFailed") : t("awayCut"));
          return;
        }
        await pause(part.lines.length > 100_000 ? 0 : 2000);
      }
    } finally {
      followed.current.delete(run);
      release(sid);
    }
  };
  const awayKey = awayRuns.map(a => a.away.run).join(" ");
  useEffect(() => { for (const { sid, away } of awayRuns) void follow(sid, away); }, [awayKey, granted]);

  // Stop only this chat: its flag, its queued permission questions, its native pools.
  const stopSession = (sid: string) => {
    const gone = awayOf(sid);
    if (gone) { patchReply(sid, gone.at, { away: { ...gone.away, stop: true } }); return; }
    stoppedSessions.current.add(sid);
    approval.dismiss(sid);
    stopCodex(codexRuns.current, sid);
    const slot = leadSlots.current.get(sid);
    // The user may have chosen another engine since this reply began.
    if (slot !== undefined || (provider.local && !useCodexEngine)) {
      if (slot !== undefined && teamSessions.current.has(sid)) stopTeam(slot); else stopLocal(undefined, slot);
    }
    provider.store.stopChat(sid);
    provider.store.stopChat(sid + ":suggestion");
  };

  // "resume" continues the last run of this chat under the same request and reply.
  // A message sent while this chat is working waits in its queue and goes out
  // when the current reply ends (see the dequeue effect below).
  const here: Place = { sid: activeSessionId, projectId: activeProjectId, root, connected, access, custom };
  // `where` is the open chat, or the chat of a scheduled task that nobody looks at.
  const send = (text: string, historyText?: string, resume?: TeamRun, images?: ImagePart[], queuedQuotes?: Quote[], where = here, files?: AttachedFile[]): boolean => {
    const { sid, projectId, root, connected, access, custom, reviewer, repairs = 0, away } = where;
    const expand = (text: string) => expandWith(text, custom);
    if (workingRef.current.has(sid)) {
      if (resume) return false;
      setQueued(prev => ({ ...prev, [sid]: [...(prev[sid] ?? []),
        { text, historyText, images, files, quotes: queuedQuotes ?? quoteDrafts[sid], custom }] }));
      clearSuggestion(sid);
      return true;
    }
    if (updates.installing || !readyEngine) return false;
    if (restoring) return false;
    if (root && !connected) { void (place(root) ? reconnect(projectId, root) : pickFolder(projectId)); return false; }
    const host = place(root)?.host;
    if (useCodexEngine && host) { setFolderError(codexLabels(lang)[4]); return false; }
    if (useCodexEngine && images?.some(i => !/^image\/(png|jpeg|webp)$/.test(i.mediaType))) { setFolderError(codexProblem(lang, "photo")); return false; }
    if (host && provider.local && !useCodexEngine && !freeModel(provider.selected!.id)) { setFolderError(t("serverFreeOnly")); return false; }
    // No mode picker: the request itself decides plan-only, team, or plain chat.
    const command = expand(text);
    const decided = resume ? "team" : reviewer ? "plan" : repairs ? "chat" : command?.mode ?? decideMode(text);
    if (away && (useCodexEngine || !(host && provider.local))) return false;
    const agent = decided === "plan" ? "Plan" : "Build";
    const coordinatedRun = !!root && (useCodexEngine || provider.local) && decided === "team" && !away;
    let slot: number | undefined;
    if (!useCodexEngine && provider.local && !away) {
      const used = new Set(leadSlots.current.values());
      slot = Array.from({ length: LEAD_SLOTS }, (_, i) => i + 1).find(n => !used.has(n));
      if (slot === undefined) { setFolderError(t("slotsBusy")); return false; }
    }
    stoppedSessions.current.delete(sid);
    // The engine session of the author has not seen the review. The next message starts from the history.
    if (reviewer) forgetCursor(scope => scope[2] === sid);
    if (useCodexEngine) forgetCursor(scope => scope[2] === sid); else forgetCodexThread(sid);
    clearSuggestion(sid);
    provider.store.stopChat(sid + ":suggestion");
    if (!projectId) createProject(t("chats"), sid);
    // Name a new chat after its first request.
    const requestTitle = (command?.title ?? text).trim() || quoteDrafts[sid]?.find(q => q.comment.trim())?.comment.trim() || "";
    const title = requestTitle.split("\n")[0].replace(/^[#*\s]+/, "").slice(0, 60);
    if (title && !blocksBySession[sid]?.length) setProjects(ps => ps.map(p => ({ ...p, sessions: p.sessions.map(s =>
      s.id === sid && newTitles.includes(s.title) ? { ...s, title } : s) })));
    workingRef.current.add(sid);
    setWorkingSessions(prev => prev.includes(sid) ? prev : [...prev, sid]);
    if (slot !== undefined) leadSlots.current.set(sid, slot);
    setStarts(prev => ({ ...prev, [sid]: Date.now() }));
    const onStage = (stage?: EngineStage) => {
      if (stage) work.phase("engine", t(stage)); else work.phase("model");
      setStages(prev => {
        const next = { ...prev };
        if (stage) next[sid] = stage; else delete next[sid];
        return next;
      });
    };
    const teamCrew = decided === "team" && !useCodexEngine ? provider.team : undefined;
    // A saved lead choice wins; otherwise the chat model the user picked leads.
    const crew = teamCrew ? {
      lead: provider.teamChoice.lead ? teamCrew.lead : provider.selected ?? teamCrew.lead,
      worker: teamCrew.worker,
    } : undefined;
    if (host && crew && provider.selected) {
      if (!freeModel(crew.lead.id)) crew.lead = provider.selected;
      if (!freeModel(crew.worker.id)) crew.worker = provider.selected;
    }
    // Accounts stay on this computer. A server has one address with limits of its own.
    const profile = host ? hostProfile(host) : provider.profile;
    const profiles = host ? [profile] : provider.profiles;
    const spare = (host ? provider.spare.filter(freeModel) : provider.spare).filter(id => !reviewer || id !== provider.selected?.id);
    const quotes = resume ? undefined : queuedQuotes ?? quoteDrafts[sid];
    const earlier = resume ? (blocksBySession[sid] ?? []).slice(0, resume.at! - 1) : blocksBySession[sid] ?? [];
    // Files of earlier messages go along again, the newest first while there is room.
    const withFiles = new Map<Block, string>();
    let room = FILES_ROOM / 2;
    for (const b of [...earlier].reverse()) if (b.type === "user" && b.files) {
      const content = resentPrompt(b.text, t("attachedFilesList", { names: b.files.join(", ") }), filesOf(b.attached), room);
      room -= content.length;
      withFiles.set(b, content);
    }
    const history: ChatMessage[] = [
      {
        role: "system",
        content: t("systemPrompt"),
      },
      ...earlier
        .filter((b): b is Extract<Block, { type: "user" } | { type: "assistant" }> =>
          b.type === "user" || b.type === "assistant",
        )
        .map((b) => {
          const past = b.type === "user" ? b.images?.map(toImagePart).filter((image): image is ImagePart => !!image) : undefined;
          return { role: b.type, content: b.type === "user" ? withQuotes(expand(withFiles.get(b) ?? b.text)?.text ?? withFiles.get(b) ?? b.text, b.quotes)
            : (b.review ? "[Another model checked the work above and wrote:]\n" : "") + (b.text || "[This reply was cut off before its first word.]") + (b.undone ? "\n\n[The user undid the file edits of this reply. Read the files again before relying on them.]" : ""),
            ...(past?.length && { images: past }) };
        }),
      { role: "user", content: withQuotes(expand(historyText ?? text)?.text ?? historyText ?? text, quotes), ...(images?.length && { images }) },
    ];
    if (away && root) {
      const run = crypto.randomUUID(), model = provider.selected!.id;
      const task: Away = { run, root, at: Date.now(), hours: away, model };
      followed.current.add(run);
      setBlocksBySession(m => ({ ...m, [sid]: [...(m[sid] ?? []),
        { type: "user", text, ...(quotes?.length && { quotes }), ...(images?.length && { images: images.map(imageDataUrl) }),
          ...(files?.length && { files: files.map(f => f.name), attached: keepFiles(sid, files) }) },
        { type: "assistant", text: "", journal: run, away: task }] }));
      const held = Object.fromEntries([...provider.limitsOf()].filter(([key, until]) => key.startsWith(profile + ":") && until > Date.now())
        .map(([key, until]) => [key.slice(key.indexOf(":") + 1), until / 1000]));
      void (async () => {
        try {
          const notes = memoryText(await readMemory((path, end) => invoke<string | null>("project_action", { root, action: { tool: "peek", path, end } })), agent === "Build");
          await invoke("away_start", { root, run, task: { models: [...new Set([model, ...spare])].slice(0, 8), held, prompt: wholePrompt(history, notes),
            images: recentImages(history), build: agent === "Build", hours: away } });
        } catch (error) {
          // A lost connection says nothing about the start. Reading the task will tell.
          if (error !== "ssh") {
            followed.current.delete(run);
            const now = awayOf(sid, run);
            if (now) patchReply(sid, now.at, { text: error === "away_busy" ? t("awayBusy") : trouble(error), away: undefined, journal: undefined });
            release(sid);
            return;
          }
        }
        followed.current.delete(run);
        void follow(sid, awayOf(sid, run)?.away ?? task);
      })();
      return true;
    }
    const priorChanges = resume ? (blocksBySession[sid]?.[resume.at!] as { changes?: FileChange[] } | undefined)?.changes ?? [] : [];
    const journalId = crypto.randomUUID(), work = keepJournal(journalId, sid);
    if (resume) setLastAssistantText(sid, "");
    else setBlocksBySession((m) => ({
      ...m,
      [sid]: [
        ...(m[sid] ?? []),
        { type: "user", text, ...(quotes?.length && { quotes }), ...(images?.length && { images: images.map(imageDataUrl) }),
          ...(files?.length && { files: files.map(f => f.name), attached: keepFiles(sid, files) }) },
        { type: "assistant", text: "", journal: journalId, ...(reviewer && { review: reviewer.name }) },
      ],
    }));
    if (resume) patchReply(sid, resume.at!, { journal: journalId, stale: false, failed: false, cut: false });

    let textSoFar = "";
    const model = useCodexEngine ? { id: "codex", name: codex.model?.name ?? "Codex", value: "codex", provider: "openai", kind: "chat" } : reviewer ?? crew?.lead ?? provider.selected!;
    let mode: PermissionMode = access;
    const isStopped = () => stoppedSessions.current.has(sid);
    const held = () => !!root && !isStopped() && grantedNow.current.includes(root);
    const onStep = (now?: Step) => {
      work.phase(now?.kind ?? "model", now?.text, now?.id);
      setSteps(prev => {
        const old = prev[sid];
        if (old?.kind === now?.kind && old?.text === now?.text) return prev;
        const next = { ...prev };
        if (now) next[sid] = now; else delete next[sid];
        return next;
      });
    };
    const clock = (until: number) => new Date(until).toLocaleTimeString(lang, { hour: "2-digit", minute: "2-digit" });
    // The exact cause of the last attempt goes to the log of the reply, the chat keeps plain words.
    let cause = "";
    // Who gave the answer that ends the reply. The first model with it is the one closest to the user's choice.
    const refusedBy = new Map<Outcome, { name: string; why?: string }>();
    const refusalText = (name: string, outcome: Outcome, why?: string) => {
      const refusal = readRefusal(outcome);
      if (!refusal) return;
      const reason = refusal.reason ?? why;
      return t("modelHttpError", { model: name, status: refusal.status }) + " " + t(reason === "parameter" ? "whyParameter" : reason === "model" ? "whyModel"
        : reason === "credit" ? "whyCredit" : reason === "length" ? "whyLength" : "whyUnknown");
    };
    const attempted = (name: string, atProfile: number, outcome: Outcome) => {
      provider.recordLocal(name, outcome, atProfile);
      const until = limitedUntil(outcome), why = cause.split(":")[2];
      if (!refusedBy.has(outcome)) refusedBy.set(outcome, { name: nameOf(name), why });
      if (outcome !== "ok" && outcome !== "cancelled") trace("model", typeof outcome === "object" ? "limit" : String(outcome) + (cause && " " + cause), name, atProfile);
      if (outcome !== "ok" && outcome !== "cancelled") work.note("cut", until !== undefined ? t("journalLimitUntil", { time: clock(until) }) : outcome === "stalled" ? t("journalStalled")
        : refusalText(nameOf(name), outcome, why) ?? String(outcome) + (cause && cause !== String(outcome) ? " (" + cause + ")" : ""));
      cause = "";
    };
    // The notes are read once, when the message is sent, and compared after the work.
    const readNotes = () => readMemory((path, end) => invoke<string | null>("project_action", { root, action: { tool: "peek", path, end } }));
    const notes = root && connected ? readNotes() : undefined;
    const memory = async () => notes ? memoryText(await notes, agent === "Build") : "";
    let edited = false;
    const landed = (changes: FileChange[]) => { edited ||= changes.length > 0; setChanges(sid, changes); };
    const grantKey = (action: Approval) => {
      const key = chatGrant(action);
      return key && sid + " " + key;
    };
    const remembered = (action: Approval) => chatGrants.current.has(grantKey(action) ?? "");
    const lasting = (action: Approval) => host && action.kind === "run" ? undefined
      : !["web", "mcp", "site"].includes(action.kind) ? always(action)
      : grantKey(action) ? () => { chatGrants.current.add(grantKey(action)!); } : undefined;
    const always = (action: Approval) => () => {
      mode = action.kind === "run" ? "autoaccept" : "edits";
      chooseAccess(mode, sid);
    };
    const approve = (action: Approval) => {
      if (!root || !held()) return Promise.resolve(false);
      if (automatic(mode, agent, action, root) || remembered(action)) return Promise.resolve(true);
      return asked(model.name, action, agent === "Build" || action.kind === "web");
    };
    const asked = (name: string, action: Approval, always = true) => {
      const back = work.waitUser(action.kind === "run" ? action.text : action.label);
      return approval.ask(root!, name, action, always ? lasting(action) : undefined, sid).finally(back);
    };
    const question = (questions: Question[]) => {
      if (!held()) return Promise.resolve(undefined);
      const back = work.waitUser(questions[0].text);
      return approval.askUser(questions, requestTitle.slice(0, 100), sid).finally(back);
    };
    const log = root ? changeLog(root) : undefined;
    // File copies for undo. A continued run adds to the copies of its first part.
    const replyAt = resume ? resume.at! : (blocksBySession[sid]?.length ?? 0) + 1;
    const priorReply = resume ? blocksBySession[sid]?.[replyAt] : undefined;
    const priorUndo = priorReply?.type === "assistant" && !priorReply.undone ? priorReply.undo : undefined;
    const undoId = priorUndo ?? crypto.randomUUID();
    const copies = root ? recorder(path => invoke<string | null>("project_action", { root, action: { tool: "read", path } }),
      priorUndo ? loadUndo(priorUndo).then(r => r?.files ?? []) : [],
      files => {
        if (!files.length) return;
        void saveUndo({ id: undoId, sid, at: Date.now(), files }).then(() => patchReply(sid, replyAt, { undo: undoId, undone: false })).catch(() => {});
      }, !!host) : undefined;
    const touch = root && copies ? {
      before: (paths: string[]) => copies.before(paths.map(path => relative(root, path))),
      after: (paths: string[]) => copies.after(paths.map(path => relative(root, path))),
    } : undefined;
    // The chosen model stays in the message box, so the reply says when another one answers.
    const nameOf = (id: string) => plainName(provider.models.find(m => m.id === id)?.name ?? id);
    const chosen = plainName(model.name);
    const tell = (id: string) => {
      const until = modelBack(provider.limitsOf(), model.id, rotationOrder(profile, profiles));
      patchReply(sid, replyAt, { by: id === model.id ? undefined : nameOf(id), swap: id === model.id ? undefined
        : until !== undefined ? t("swapLimit", { model: nameOf(id), chosen, time: clock(until) })
        : t("swapOther", { model: nameOf(id), chosen }) });
    };
    let shots = priorReply?.type === "assistant" ? priorReply.shots ?? [] : [];
    const picture = (data: string) => patchReply(sid, replyAt, { shots: shots = [...shots, keepShot(sid, data)] });
    let step = 0;
    const carry = carrier(history, value => display(value));
    const codexProfiles = codexOrder(codex.profile, codex.profiles.map(p => p.id), codex.rotation);
    const codexLimits = codex.limitsOf();
    const codexName = (id: string) => codex.profiles.find(p => p.id === id)?.name ?? "Codex";
    // Why there is no whole reply, in the words of the user.
    let codexTrouble = "";
    // Until when a profile is on its limit. The shared list also holds profiles that only answer another chat.
    const resets = new Map(Object.entries(codex.limits));
    const readFile = (path: string) => invoke<string | null>("project_action", { root, action: { tool: "read", path } });
    const codexCall = async (profile: string, options: Omit<Parameters<typeof codexChat>[0], "sid" | "root" | "profile" | "name" | "cliPath" | "runs" | "stopped" | "approve">) => {
      const result = await codexChat({ sid, root: root ?? "", profile, ...turnModel(codex.modelsOf(profile), codex.model?.id ?? "", codex.effort), name: codexName(profile), cliPath: codex.cliPath, runs: codexRuns.current, stopped: isStopped,
        approve: action => held() ? asked("Codex", action, false) : Promise.resolve(false),
        problem: code => {
          if (code === "access") { setFolderError(codexProblem(lang, code)); return; }
          if (code === "signIn") codex.signedOut(profile);
          codexTrouble = codexProblem(lang, code);
        },
        made: async (edits: CodexEdit[]) => { await copies?.add(await snapshots(root!, edits, readFile)); }, ...options });
      if (typeof result === "object") {
        codex.recordLimit(profile, result.until);
        codexLimits.set(profile, result.until);
        resets.set(profile, result.until);
      }
      return result;
    };
    const codexSingle = async (onText: (value: string) => void): Promise<Outcome> => {
      const notes = await memory();
      const result = await withCandidates(codexProfiles.map(id => ({ key: id, label: id, value: id })), codexLimits, isStopped,
        async (profile, retry) => {
          const other = profile !== codex.profile, until = resets.get(codex.profile) ?? 0;
          if (other && !await codex.ready.ask(profile)) return "unavailable";
          if (isStopped()) return "cancelled";
          const names = { model: codexName(profile), chosen: codexName(codex.profile) };
          patchReply(sid, replyAt, { by: other ? names.model : undefined,
            swap: !other ? undefined : until > Date.now() ? t("swapLimit", { ...names, time: clock(until) }) : t("swapOther", names) });
          codexTrouble = "";
          const result = await codexCall(profile, { mode: decided === "plan" || !root ? "inspect" : mode, display: onText, step: onStep,
            prompt: history[history.length - 1].content, freshPrompt: wholePrompt(history, notes) +
              (retry ? "\nAn earlier profile reached its limit. Check the current files before continuing." : ""),
            fresh: retry || !!resume || !!reviewer, images: images?.map(imageDataUrl),
            change: files => { landed(files); setRevision(n => n + 1); } });
          // Never repeat a turn that may already have performed work. The user goes on after the reset.
          if (typeof result === "object" && result.partial) {
            codexTrouble = codexProblem(lang, "limit").replace("{name}", codexName(profile)).replace("{time}", new Date(result.until).toLocaleString(lang));
            return "cutReply";
          }
          return result;
        });
      // Profiles without a sign-in do not hide that the chosen one only waits for its limit.
      const until = resets.get(codex.profile) ?? 0;
      return result === "unavailable" && until > Date.now() ? { name: codexName(codex.profile), until }
        : typeof result === "object" ? { ...result, name: codexName(result.name) } : result;
    };
    const request = (onText: (value: string) => void): Promise<Outcome> =>
      useCodexEngine ? codexSingle(onText) :
      provider.local ? withCandidates(
        profileCandidates([model.id, ...spare], rotationOrder(profile, profiles)),
        provider.limitsOf(), isStopped,
        ({ model: candidateModel, profile }) => carry((turns, onText) => (tell(candidateModel), work.note("route", t("journalProfile", { model: candidateModel, profile })), localChat(candidateModel, turns, onText, isStopped, profile, sid, root ? {
          root, mode: agent,
          approve, touch, step: onStep, question, memory, picture,
          close: () => approval.dismiss(sid),
          refresh: () => setRevision(n => n + 1),
          done: ({ edit }) => { if (edit && log) landed(log(edit.path, edit.before, edit.after)); },
        } : undefined, undefined, onStage, slot, code => { cause = code; }))),
        ({ value: { model: candidateModel, profile } }, outcome) => attempted(candidateModel, profile, outcome))
        : provider.store.chat(sid, model.value, provider.keyId, history, onText, step++ === 0, variant);
    const display = (reply: string) => {
      textSoFar = reply;
      setLastAssistantText(sid, reply);
    };
    // Continuous plain chat (local profiles or direct keys): when every route
    // is paused, wait for the earliest reset and ask again instead of ending.
    const waiting = async (outcome: Outcome) => {
      const until = limitedUntil(outcome);
      if (until !== undefined) onStep(limitStep(until, lang));
      const go = await waitForLimit(outcome, isStopped);
      onStep(undefined);
      return go;
    };
    const codexTeam = async (): Promise<Outcome> => {
      if (!root) return "localError";
      forgetCodexThread(sid);
      const notes = await memory();
      // Edits of agents and of turns that are over. The turn at work sends its own list anew each time.
      let settled: FileChange[] = [];
      const show = (now: FileChange[] = []) => { landed(joinChanges(settled, now)); setRevision(n => n + 1); };
      let approvals = Promise.resolve();
      const apply = (edits: Proposal[]) => applyProposals(edits, {
        read: readFile,
        allow: async ({ path, before, after }) => {
          if (!held() || sensitive({ kind: "write", label: path, text: "" })) return false;
          const decision = approvals.then(() => approve({ kind: "write", label: path, text: after, before }));
          approvals = decision.then(() => {}, () => {});
          return await decision && held();
        },
        write: async ({ path, before, after }) => {
          if (!held()) throw Error("Stopped");
          await copies?.before([path]);
          try { await invoke("project_action", { root, action: { tool: "write", path, before, content: after } }); }
          finally { await copies?.after([path]); }
          settled = joinChanges(settled, [diffFile(path, before ?? "", after)]);
          show();
        },
      });
      return runCodexTeam({ request: history[history.length - 1].content, historyContext: wholePrompt(history, notes) + "\n\n",
        resume: resume?.jobs, profiles: await codex.ready.filter(codexProfiles, codex.profile), limits: codexLimits, stopped: isStopped, wait: waiting,
        nameOf: codexName,
        cancel: () => stopCodex(codexRuns.current, sid), display, apply,
        progress: state => { if (run) setRuns(prev => recordRun(prev, { ...run, ...state })); },
        call: async (profile, prompt, inspect, worker, text) => {
          let made: FileChange[] = [];
          codexTrouble = "";
          const result = await codexCall(profile, { scope: worker + "-" + crypto.randomUUID(), persist: false,
            mode: inspect ? "inspect" : mode, display: text, step: inspect ? undefined : onStep, prompt, freshPrompt: prompt, fresh: true,
            images: worker === 0 ? images?.map(imageDataUrl) : undefined, change: files => show(made = files) });
          settled = joinChanges(settled, made);
          return result;
        } }).then(result => typeof result === "object" ? { ...result, name: codexName(result.name) } : result);
    };
    let stalled = false;
    const single = async () => {
      let last: Awaited<ReturnType<typeof request>> = "localError";
      for (let round = 0; round < 8; round++) {
        step = 0;
        last = await request(display);
        if (isStopped()) return last;
        // Every route stalled: one more try, then say so.
        if (last === "stalled" && !stalled) { stalled = true; continue; }
        if (limitedUntil(last) === undefined) return last;
        if (round === 7 || !await waiting(last)) return isStopped() ? "cancelled" : last;
      }
      return last;
    };
    const coordinated = coordinatedRun;
    if (coordinated) teamSessions.current.add(sid);
    const run = coordinated ? resume ? { id: resume.id, sid, at: resume.at, startedAt: resume.startedAt, title: resume.title } : { id: crypto.randomUUID(), sid, at: (blocksBySession[sid]?.length ?? 0) + 1, startedAt: Date.now(), title: requestTitle.slice(0, 100) } : null;
    const task = coordinated && useCodexEngine ? codexTeam() : coordinated ? runTeam({
      waiting, root, model: model.id, workerModel: crew?.worker.id ?? model.id, spare, limits: provider.limitsOf(), resume: resume?.jobs, profile, profiles, history, display,
      slot, record: (attemptProfile, attemptModel, outcome) => attempted(attemptModel, attemptProfile, outcome),
      stopped: isStopped,
      progress: state => { if (run) setRuns(prev => recordRun(prev, { ...run, ...state })); },
      approve: (name, action) => asked(name, action),
      memory,
      automatic: action => held() && (automatic(mode, "Build", action, root) || remembered(action)),
      changes: files => landed([...priorChanges.filter(old => !files.some(f => f.path === old.path)), ...files]),
      dismiss: () => approval.dismiss(sid), refresh: () => setRevision(n => n + 1), touch, step: onStep, question, picture,
    }) : root && !provider.local && !useCodexEngine ? runAgent({
      root, history, request, display, build: agent === "Build", lang,
      rules: async () => await projectRules(path => invoke<string | null>("project_action", { root, action: { tool: "peek", path, end: false } })) + "\n" + await memory(),
      stopped: isStopped,
      wait: waiting,
      approve,
      perform: async action => {
        onStep({ kind: action.tool === "write" ? "edit" : action.tool === "run" ? "run" : action.tool === "search" ? "search" : "read", text: action.tool === "run" ? action.command : action.path });
        if (action.tool === "write") await copies?.before([action.path]);
        const output = await invoke<string | null>("project_action", { root, action })
          .finally(() => { onStep(undefined); return action.tool === "write" ? copies?.after([action.path]) : undefined; });
        if (action.tool === "write") landed(log!(action.path, action.before ?? "", action.content));
        if (action.tool === "write" || action.tool === "run") setRevision(n => n + 1);
        return output;
      },
    }) : single();
    let suggestAfter = false;
    // An edit cut off by Stop still gets its copy before the chat is free again.
    if (!provider.local) work.note("route", model.name);
    let repairing = false;
    // The project's own check. A failure goes back to the agent, a few times at most.
    const checkWork = async () => {
      const rule = projectsNow.current.find(p => p.id === projectId)?.check;
      if (!rule?.on || !root || !held()) return;
      // On a server every command asks, unless the user opened this chat fully.
      if (host && !await approve({ kind: "run", label: root, text: rule.command, native: true })) return;
      if (!held()) return;
      onStep({ kind: "check", text: rule.command });
      const check = await runCheck(root, rule.command, isStopped);
      onStep(undefined);
      setRevision(n => n + 1);
      if (!check) return;
      patchReply(sid, replyAt, { check });
      if (check.ok || check.broken || repairs >= REPAIRS || !held()) return;
      repairing = true;
      setRepairs(all => [...all, { text: t("checkRepair", { command: rule.command, n: repairs + 1, of: REPAIRS }), prompt: repairPrompt(check),
        where: { ...where, access: mode, repairs: repairs + 1 } }]);
    };
    void task.finally(() => copies?.settle()).then(async result => {
      if (result === "ok" && edited && !isStopped()) await checkWork().catch(() => {});
      work.end(isStopped() ? "stopped" : ending(result), "");
      if (edited && notes && result === "ok") void Promise.all([notes, readNotes()])
        .then(([before, after]) => { if (forgotten(before, after)) patchReply(sid, replyAt, { stale: true }); });
      if (result !== "ok") {
        patchReply(sid, replyAt, { failed: true });
        if (!provider.local && result !== "cancelled") trace("model", typeof result === "object" ? "limit" : String(result), model.name);
      }
      if (result === "ok") {
        suggestAfter = hints && !isStopped() && !repairing;
        if (!textSoFar) setLastAssistantText(sid, t("emptyResponse"));
      } else if (result === "interrupted") {
        setLastAssistantText(sid, [textSoFar, t("interruptedReply")].filter(Boolean).join("\n\n"));
      } else if (result === "cancelled") {
        setLastAssistantText(sid, [textSoFar, isStopped() || provider.local ? t("stoppedReply") : t("interruptedReply")].filter(Boolean).join("\n\n"));
      } else {
        const failed = refusedBy.get(result) ?? { name: provider.local ? chosen : model.name + " (" + sourceName(model) + ")" };
        const message = typeof result === "object"
          ? t("limitedModel", { model: nameOf(result.name) }) + " " + t(result.clientHint ? "clientLimit" : result.free ? "freeLimit" : "rateLimited") + " " + t(result.estimated ? "localPause" : "retryTime", {
            time: new Date(result.until).toLocaleString(lang),
          }) + (crew ? " " + t("teamLimit") : "")
          : provider.local && result === 429 ? t("profileRateLimit") + (crew ? " " + t("teamLimit") : "")
          : useCodexEngine && codexTrouble && ["localError", "cutReply", "unavailable"].includes(String(result)) ? codexTrouble
          : useCodexEngine && result === "localError" ? codexLabels(lang)[3]
          : result === "stalled" ? t("modelStalled")
          : result === "engineTimeout" || result === "engineDisconnected" ? t(result) + " " + t("checkBeforeRetry")
          : serverFailure(result) ? trouble(result)
          : result === "unavailable" && provider.local ? t("localReplyError")
          : result === "localError" ? t("localReplyError")
          : result === "toolDenied" ? t("toolDenied")
          : result === "badImage" ? t("badImage")
          : result === "emptyReply" ? t("emptyReply")
          : result === "cutReply" ? t("cutReply")
          : result === 403 ? t("deniedModel")
          : result === 401 ? t("invalidKey")
          : refusalText(failed.name, result, failed.why) ?? t("keysUnavailable");
        setLastAssistantText(sid, [textSoFar, message].filter(Boolean).join("\n"));
      }
    }).catch(error => { trace("window", describe(error)); work.end("failed", ""); patchReply(sid, replyAt, { failed: true }); setLastAssistantText(sid, t("interruptedReply")); }).finally(() => {
      onStage(undefined);
      onStep(undefined);
      workingRef.current.delete(sid);
      setWorkingSessions(prev => prev.filter(id => id !== sid));
      leadSlots.current.delete(sid);
      teamSessions.current.delete(sid);
      if (!isStopped() && !repairing && !queuedRef.current[sid]?.some(item => !item.held)) callUser();
      if (suggestAfter && !isStopped() && where === here) suggestNext(sid, model, history, textSoFar);
    });
    return true;
  };

  // Repairs wait until their chat has ended the reply that failed the check.
  const projectsNow = useRef(projects);
  projectsNow.current = projects;
  const [filesRead, setFilesRead] = useState(0);
  const [repairs, setRepairs] = useState<{ text: string; prompt: string; where: Place }[]>([]);
  useEffect(() => {
    const ready = repairs.filter(r => !workingSessions.includes(r.where.sid));
    if (!ready.length) return;
    const attached = ready.flatMap(r => filesIn(blocksBySession[r.where.sid]));
    if (!filesReady(attached)) { void loadFiles(attached).then(() => setFilesRead(n => n + 1)); return; }
    // One that cannot start now, because all places are taken for example, is tried again later.
    const done = ready.filter(({ text, prompt, where }) => !projects.some(p => p.sessions.some(s => s.id === where.sid))
      || sendNow.current(text, prompt, undefined, undefined, [], where));
    if (done.length) setRepairs(all => all.filter(r => !done.includes(r)));
  }, [repairs, workingSessions, filesRead, updates.installing, provider.selected]);
  const [checkFor, setCheckFor] = useState("");
  const checked = projects.find(p => p.id === checkFor);

  // The catalog of a direct key has no prices. The providers' own pages say which models are free.
  const priced = provider.local ? provider.models : provider.models.map(m => ({ ...m, free: freeModel(m.provider + "/" + m.id) }));
  const reviewer = useCodexEngine && root ? { id: "codex", name: "Codex", value: "codex", provider: "openai", kind: "chat" as const, ready: 1 }
    : provider.selected && reviewerFor(place(root) && provider.local ? priced.filter(m => freeModel(m.id)) : priced, provider.selected, provider.ratings.scores);
  const reviewReply = (at: number) => {
    const all = blocksBySession[activeSessionId] ?? [], reply = all[at], asked = all.slice(0, at).filter(b => b.type === "user").pop();
    if (reply?.type !== "assistant" || !reviewer) return;
    const prompt = reviewPrompt(asked?.type === "user" ? asked.text : "", reply);
    send(t("reviewRequest"), useCodexEngine ? prompt.replace("Another model did the work below.", "A previous session did the work below.") : prompt,
      undefined, undefined, [], { ...here, reviewer });
  };
  // The same message again, with everything that came with it.
  const retryReply = async (at: number) => {
    const asked = blocks[at - 1];
    if (asked?.type !== "user") return;
    await loadFiles(filesIn(blocks));
    noteGone(asked);
    const files = filesOf(asked.attached);
    const text = asked.files ? resentPrompt(asked.text, t("attachedFilesList", { names: asked.files.join(", ") }), files) : undefined;
    const images = asked.images?.map(toImagePart).filter((image): image is ImagePart => !!image);
    sendNow.current(asked.text, text, undefined, images?.length ? images : undefined, asked.quotes ?? [], here, files);
  };
  const fixFound = (at: number) => {
    const reply = blocksBySession[activeSessionId]?.[at];
    if (reply?.type !== "assistant") return;
    if (reply.review) send(t("reviewFix"), undefined, undefined, undefined, []);
    else if (reply.check) send(t("checkFix", { command: reply.check.command }), repairPrompt(reply.check), undefined, undefined, [], { ...here, repairs: 1 });
  };

  // Tasks on a schedule. Each run is a new chat in the background.
  const [tasks, setTasks] = useState(() => readTasks(localStorage.getItem(TASKS_KEY)));
  const [brokenTasks, setBrokenTasks] = useState(() => { const raw = localStorage.getItem(TASKS_KEY); return damagedTasks(raw) ? raw! : ""; });
  useEffect(() => { if (brokenTasks) void keepBroken(brokenTasks).catch(() => {}); }, [brokenTasks]);
  useEffect(() => {
    try { localStorage.setItem(TASKS_KEY, JSON.stringify(tasks)); } catch { setSaveFailed(true); }
  }, [tasks]);
  const sendNow = useRef(send);
  sendNow.current = send;
  const starting = useRef(false);
  const unreachable = useRef(new Map<string, number>());
  const postponed = useRef(new Map<string, number>());
  // Without `slot` the user started it by hand. Resolves to a problem to show.
  const startTask = async (task: Task, slot?: number): Promise<string | undefined> => {
    // One place stays free, so a task never keeps the user from writing.
    const places = LEAD_SLOTS - (slot === undefined ? 0 : 1);
    if (starting.current || updates.installing || !readyEngine ||
        (!useCodexEngine && provider.local && leadSlots.current.size >= places) || task.runs.some(run => run.sid && workingRef.current.has(run.sid))) return t("taskBusy");
    const project = projects.find(p => p.id === task.projectId);
    if (!project) return t("taskNoProject");
    const { root } = project;
    const record = (run: { sid?: string; problem?: string }) =>
      setTasks(all => all.map(old => old.id === task.id ? afterRun(old, { at: Date.now(), ...run }, slot) : old));
    const fail = (problem: string) => { unreachable.current.delete(task.id); record({ problem }); return problem; };
    starting.current = true;
    try {
      if (place(root) && provider.local && !useCodexEngine && !freeModel(provider.selected!.id)) return fail(t("serverFreeOnly"));
      if (root) {
        try {
          if (!await invoke<boolean>("restore_project", { root })) return fail(t("taskNoFolder"));
        } catch (e) {
          // After sleep the network may still be on its way, so a planned run gets a second try.
          const first = unreachable.current.get(task.id);
          if (slot !== undefined && first === undefined) { unreachable.current.set(task.id, Date.now()); return trouble(e); }
          return fail(trouble(e));
        }
        grantedNow.current = [...grantedNow.current.filter(path => path !== root), root];
        setGranted(paths => paths.includes(root) ? paths : [...paths, root]);
      }
      const custom = await loadCustom(root);
      unreachable.current.delete(task.id);
      const sid = crypto.randomUUID(), access = taskAccess(task.access, root);
      if (!sendNow.current(task.prompt, undefined, undefined, undefined, undefined,
        { sid, projectId: task.projectId, root, connected: !!root, access, custom })) {
        // Something changed while the folder was opened. The plan stays and is tried again a little later.
        postponed.current.set(task.id, Date.now());
        return t("taskBusy");
      }
      postponed.current.delete(task.id);
      setProjects(ps => ps.map(p => p.id === task.projectId ? { ...p, sessions: [...p.sessions, { id: sid, title: task.title, letter: "T",
        ...(access !== "prompt" && { permission: { scope: JSON.stringify([root, useCodexEngine ? "codex" : provider.local]), mode: access } }) }] } : p));
      record({ sid });
    } finally { starting.current = false; }
  };
  const checkTasks = () => {
    const now = Date.now();
    for (const task of tasks) {
      const slot = due(task, now), failed = unreachable.current.get(task.id) ?? postponed.current.get(task.id);
      if (slot === undefined || (failed !== undefined && now - failed < 120_000) || !projects.some(p => p.id === task.projectId)) continue;
      void startTask(task, slot);
    }
  };
  const checkNow = useRef(checkTasks);
  checkNow.current = checkTasks;
  useEffect(() => {
    const timer = setInterval(() => checkNow.current(), 15_000);
    return () => clearInterval(timer);
  }, []);
  // Forget the chats of old runs, unless one is open, busy or was continued.
  useEffect(() => {
    const known = new Set(projects.flatMap(p => p.sessions.map(s => s.id)));
    const old = new Set(tasks.flatMap(task => oldChats(task, sid =>
      !known.has(sid) || sid === activeSessionId || workingRef.current.has(sid) || drafts[sid] ? Infinity : blocksBySession[sid]?.length ?? 0)));
    if (!old.size) return;
    forgetCursor(scope => old.has(String(scope[2])));
    for (const sid of old) forgetCodexThread(sid);
    setRuns(prev => prev.filter(run => !old.has(run.sid)));
    setBlocksBySession(prev => Object.fromEntries(Object.entries(prev).filter(([sid]) => !old.has(sid))));
    setProjects(ps => ps.map(p => ({ ...p, sessions: p.sessions.filter(s => !old.has(s.id)) }))
      .filter(p => p.root || p.sessions.length)
      .map(p => p.sessions.length ? p : { ...p, sessions: [{ id: crypto.randomUUID(), title: t("newSession"), letter: "N" }] }));
  }, [tasks]);

  const resumeRun = async (id: string) => {
    const run = runs.find(r => r.id === id);
    const asked = run?.at ? blocks[run.at - 1] : undefined;
    if (run && asked?.type === "user" && run.at === blocks.length - 1) {
      await loadFiles(filesIn(blocks));
      noteGone(asked);
      const text = asked.files ? resentPrompt(asked.text, t("attachedFilesList", { names: asked.files.join(", ") }), filesOf(asked.attached)) : asked.text;
      sendNow.current(asked.text, withQuotes(expand(text)?.text ?? text, asked.quotes), run, undefined, undefined, here);
    }
  };

  // Send the oldest queued message of every chat once it is idle again, also of one that is not open.
  // An item leaves the queue only when send actually starts it.
  useEffect(() => {
    if (restoring || !readyEngine) return;
    for (const sid of readyQueues(queued, id => workingSessions.includes(id) || workingRef.current.has(id), activeSessionId)) {
      // Those left from before a restart wait for the user.
      const at = queued[sid].findIndex(item => !item.held);
      if (at < 0) continue;
      const head = queued[sid][at];
      const attached = filesIn(blocksBySession[sid]);
      if (!filesReady(attached)) { void loadFiles(attached).then(() => setFilesRead(n => n + 1)); continue; }
      let where: Place | undefined;
      if (sid !== activeSessionId) {
        const project = projects.find(p => p.sessions.some(s => s.id === sid)), root = project?.root;
        // Nothing may ask for a folder or report a full house on behalf of a chat nobody looks at.
        if (!project || (root && !granted.includes(root)) || (provider.local && leadSlots.current.size >= LEAD_SLOTS)) continue;
        where = { sid, projectId: project.id, root, connected: !!root, access: accessOf(project, sid), custom: head.custom };
      }
      if (send(head.text, head.historyText, undefined, head.images, head.quotes ?? [], where, head.files)) setQueued(prev => removeQueued(prev, sid, at));
    }
  }, [queued, activeSessionId, workingSessions, restoring, granted, provider.selected, readyEngine, filesRead]);
  // Back into the message box, in front of what is already there.
  const editQueued = (index: number) => {
    const item = queued[activeSessionId]?.[index];
    if (!item) return;
    setQueued(prev => removeQueued(prev, activeSessionId, index));
    const only = item.text === t("attachedFiles") && (item.files?.length || item.images?.length) ? "" : item.text;
    setDraft([only, drafts[activeSessionId]].filter(Boolean).join("\n\n"));
    if (item.quotes?.length) updateQuotes([...item.quotes, ...quoteDrafts[activeSessionId] ?? []]);
    return { images: item.images?.map(imageDataUrl), files: item.files };
  };
  const exportChat = () => saveFile(exportName(activeTitle), chatMarkdown(activeTitle, blocks, { you: t("exportYou"), agent: "NeoVan",
    files: t("attachedFiles"), pictures: t("exportPictures"), changed: t("changedFiles"), check: t("checkTitle") }), "text/markdown");

  const listFiles = useCallback(async () =>
    (await invoke<string | null>("project_action", { root, action: { tool: "files" } }) ?? "").split("\n").filter(Boolean), [root]);

  // Read again whenever the list opens, so an edited file works at once.
  const customFor = useRef<string | undefined>(undefined);
  const refreshCommands = useCallback(() => {
    const from = connected ? root : undefined;
    void loadCustom(from).then(found => { if (customFor.current === from) setCustom(found); });
  }, [root, connected]);
  useEffect(() => {
    customFor.current = connected ? root : undefined;
    setCustom([]);
    refreshCommands();
  }, [refreshCommands]);

  const refreshOpen = useCallback(() => { if (!place(root)) refreshCommands(); }, [root, refreshCommands]);

  const runCommand = (name: AppCommand) => {
    if (name === "new") return newSession();
    const at = blocks.reduce((found, b, i) => b.type === "assistant" && b.undo && !b.undone ? i : found, -1);
    if (at < 0) return setFolderError(t("undoNothing"));
    void undoReply(at).then(problem => { if (problem) setFolderError(problem); });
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

  const branchChat = async (index: number) => {
    await loadFiles(filesIn(blocksBySession[activeSessionId]));
    const branch = branchAt(blocksBySession[activeSessionId] ?? [], index);
    const source = activeProject?.sessions.find(s => s.id === activeSessionId);
    if (!branch || !source) return;
    const id = crypto.randomUUID();
    setProjects(ps => ps.map(p => p.id !== activeProjectId ? p : { ...p, sessions: p.sessions.flatMap(s => s.id !== source.id ? [s]
      : [s, { id, title: source.title.endsWith(t("branchTitle", { title: "" })) ? source.title : t("branchTitle", { title: source.title }).slice(0, 80), letter: "B" }]) }));
    if (branch.blocks.length) setBlocksBySession(m => ({ ...m, [id]: branch.blocks }));
    if (branch.draft) setDrafts(prev => ({ ...prev, [id]: branch.draft }));
    if (branch.quotes) updateQuotes(branch.quotes.map(q => ({ ...q, id: crypto.randomUUID() })), id);
    const files = filesOf(branch.attached);
    const asked = blocksBySession[activeSessionId]?.[index];
    if (asked?.type === "user") noteGone(asked);
    const again = [...(branch.images ?? []).map(imageFile), ...(files ?? []).map(asFile)];
    if (again.length) void drafting.set(id, () => again).then(ok => { if (!ok) setUnsaved(true); });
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
    if (archived && workingRef.current.has(sid)) return;
    const target = projects.find(p => p.id === pid);
    if (!target) return;
    let sessions = target.sessions.map(s => s.id === sid ? { ...s, archived: archived || undefined } : s);
    const next = sessions.find(s => !s.archived);
    if (!next) sessions = [...sessions, { id: crypto.randomUUID(), title: t("newSession"), letter: "N" }];
    setProjects(ps => ps.map(p => p.id === pid ? { ...p, sessions } : p));
    if (archived && sid === activeSessionId) selectChat((next ?? sessions[sessions.length - 1]).id);
  };

  const pinProject = (id: string) => setProjects(ps => ps.map(p => p.id === id ? { ...p, pinned: !p.pinned } : p));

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
    if (workingRef.current.has(sid)) return;
    if (sid === activeSessionId) setAgentView(undefined);
    setProjects(ps => ps.map(p => ({ ...p, sessions: p.sessions.map(s => s.id === sid ? { ...s, permission: undefined } : s) })));
    updateQuotes([], sid);
    setQueued(prev => { const next = { ...prev }; delete next[sid]; return next; });
    setRuns(prev => prev.filter(run => run.sid !== sid));
    forgetCursor(scope => scope[2] === sid);
    forgetCodexThread(sid);
    setBlocksBySession((m) => {
      const next = { ...m };
      delete next[sid];
      return next;
    });
  };

  const clearActiveSession = () => clearSessionById(activeSessionId);

  const deleteSessionById = (pid: string, sid: string) => {
    if (workingRef.current.has(sid)) return;
    void drafting.set(sid, () => []);
    updateQuotes([], sid);
    setQueued(prev => { const next = { ...prev }; delete next[sid]; return next; });
    setRuns(prev => prev.filter(run => run.sid !== sid));
    const wasActive = sid === activeSessionId;
    forgetCursor(scope => scope[2] === sid);
    forgetCodexThread(sid);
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
  const blocked = removing?.sessions.some(s => workingRef.current.has(s.id));
  const confirmRemoval = () => {
    if (!removing || blocked) return;
    const next = removeProject({projects, activeProjectId, activeSessionId, blocksBySession, drafts, quoteDrafts, runs}, removing.id);
    for (const session of removing.sessions) forgetCodexThread(session.id);
    if (removing.id === activeProjectId) {
      if (removing.root) forgetCursor(scope => scope[3] === removing.root);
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
    ...(workingSessions.includes(activeSessionId) ? [{ label: t("stop"), run: () => stopSession(activeSessionId) }] : []),
    ...(blocks.length ? [{ label: t("exportChat"), run: exportChat }] : []),
    ...(activeProject && !activeProject.sessions.find(s => s.id === activeSessionId)?.archived && !workingSessions.includes(activeSessionId)
      ? [{ label: t("archive"), run: () => archiveSession(activeProject.id, activeSessionId, true) }] : []),
    ...(activeProject ? [{ label: t(activeProject.pinned ? "unpin" : "pin") + ": " + activeProject.name, run: () => pinProject(activeProject.id) }] : []),
    ...(activeProject?.root && isTauri() ? [{ label: t("checkTitle") + ": " + activeProject.name, run: () => setCheckFor(activeProject.id) }] : []),
    { label: t("tasksPage"), run: () => setSettingsPage("tasks") },
    ...projects.flatMap(p => p.sessions.map(s => ({ label: s.title, hint: p.name, found: true, run: () => openSession(p, s.id) }))),
    ...provider.models.filter(m => m.ready).map(m => ({ label: plainName(m.name), hint: t("paletteModel"), found: true, run: () => provider.selectModel(m.value) })),
    ...THEMES.map(theme => ({ label: theme.id === "white" ? t(light ? "whiteTheme" : "graphiteTheme") : theme.name, hint: t("paletteTheme"), found: true, run: () => setThemeId(theme.id) })),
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
      // A key held down is one press.
      if (e.repeat) return;
      const k = e.key.toLowerCase();
      if (document.querySelector("dialog[open]") || settingsPage || approval.pending.current) return;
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
      className={`app${sideOpen ? "" : " no-side"}${compact ? " compact" : ""}${motion && !calm ? "" : " no-motion"}`}
    >
      <Titlebar onMenu={() => setPaletteOpen(true)} sideOpen={sideOpen} onToggleSide={() => setSideOpen((v) => !v)} />
      <Sidebar
        projects={projects}
        activeSessionId={activeSessionId}
        runs={runs} agentView={viewed ? agentView : undefined}
        working={workingSessions}
        searchText={searchText}
        onOpenAgent={(project, run, index) => { openSession(project, run.sid); openAgent(run.id, index); }}
        onArchive={archiveSession}
        onPin={pinProject} waiting={Object.fromEntries(Object.entries(queued).map(([sid, all]) => [sid, all.length]))}
        onPickFolder={isTauri() ? () => pickFolder() : undefined}
        onPickServer={isTauri() ? () => { setSettingsPage(null); setServer({}); } : undefined}
        onCreateProject={createProject}
        onNewSession={newSession}
        onOpenSession={openSession}
        onOpenSettings={() => setSettingsPage("general")}
        onOpenTasks={() => setSettingsPage("tasks")}
        onProjectStyleChange={changeProjectStyle}
        onNewSessionInProject={newSessionInProject}
        onAssignFolder={isTauri() ? pickFolder : undefined}
        onRemoveProject={setRemoveId} onRenameProject={renameProject} onCheckProject={isTauri() ? setCheckFor : undefined}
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
                working={workingSessions.includes(activeSessionId)}
                meters={meters}
                panelOpen={panelOpen}
                onTogglePanel={() => setPanelOpen((v) => !v)}
                onRenameSession={renameActiveSession}
                onClearSession={clearActiveSession}
                onDeleteSession={deleteActiveSession}
                onExport={blocks.length ? exportChat : undefined}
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
                {!connected && !restoring && <button className="set-btn" onClick={() => place(root) ? reconnect(activeProjectId, root) : pickFolder(activeProjectId)}>
                  {t(place(root) ? "reconnect" : "reopenFolder")}
                </button>}
                {connected && place(root) && <ServerHealth key={place(root)!.host} host={place(root)!.host}
                  onFix={health => { const { host } = place(root)!; send(t("healthRequest", { host }), healthPrompt(host, health), undefined, undefined, []); }} />}
                {connected && <button className="set-btn" onClick={() => setPanelOpen(v => !v)}>
                  {t("filesLabel")}
                </button>}
              </div>}
              {activeProject && !root && isTauri() && <div className="folder-status">
                <span className="project-path">{t("noFolder")}</span>
                <button className="set-btn" onClick={() => pickFolder(activeProjectId)}>{t("assignFolder")}</button>
              </div>}
              {broken && <div className="update-banner" role="alert">
                <span>{t("storageBroken")}</span>
                <button className="set-btn" onClick={() => saveFile("neovan-damaged-" + new Date().toISOString().slice(0, 10) + ".json", broken, "application/json")}>{t("saveCopy")}</button>
                <button aria-label={t("close")} onClick={() => setBroken("")}><X size={14}/></button>
              </div>}
              {brokenTasks && <div className="update-banner" role="alert">
                <span>{t("tasksBroken")}</span>
                <button className="set-btn" onClick={() => saveFile("neovan-damaged-tasks-" + new Date().toISOString().slice(0, 10) + ".json", brokenTasks, "application/json")}>{t("saveCopy")}</button>
                <button aria-label={t("close")} onClick={() => setBrokenTasks("")}><X size={14}/></button>
              </div>}
              {archiveLimited && !saveFailed && <div className="update-banner" role="alert">
                <span>{t("storageLow")}</span>
              </div>}
              {(saveFailed || unsaved) && <div className="update-banner" role="alert">
                <span>{t("storageFailed")}</span>
              </div>}

              <Activity mode={viewed ? "hidden" : "visible"}>
                <MessageList key={activeSessionId} blocks={blocks}
                  onResume={workingSessions.includes(activeSessionId) || !connected || !(useCodexEngine ? readyEngine : provider.team) ? undefined : resumeRun}
                  runs={chatRuns} onOpenAgent={openAgent} onQuote={addQuote}
                  working={workingSessions.includes(activeSessionId)}
                  step={steps[activeSessionId]}
                  onUndo={connected ? undoReply : undefined}
                  onBranch={activeProject ? branchChat : undefined}
                  onNotes={connected ? () => { send(t("notesRequest")); } : undefined}
                  onCheckSetup={connected && activeProject && !activeProject.check ? () => setCheckFor(activeProject.id) : undefined}
                  onReview={connected ? reviewReply : undefined} reviewer={reviewer?.name}
                  onFix={connected ? fixFound : undefined}
                  onRetry={readyEngine ? retryReply : undefined}
                  onConnect={readyEngine || connectionStage ? undefined : () => setSettingsPage("providers")}
                  undoBusy={!!activeProject?.sessions.some(s => workingSessions.includes(s.id))}
                  startedAt={starts[activeSessionId] ?? 0} autoScroll={autoScroll} />
              </Activity>
              {agentBlocks && viewed && agentView && <MessageList
                key={agentView.run + ":" + agentView.index} blocks={agentBlocks}
                onQuote={addQuote} quoteSource={viewed.title}
                working={viewed.status === "running"} startedAt={starts[activeSessionId] ?? 0} autoScroll={autoScroll} />}
              {connectionStage && <div role="status" className="engine-status">{t(connectionStage)}</div>}
              {viewed ? <div className="composer-wrap"><div className="composer-col agent-bar">
                <span><strong>{viewed.title}</strong><small>{[runLabels[viewed.status], viewed.model].filter(Boolean).join(" ")}</small></span>
              </div></div> : null}
              <Activity mode={viewed ? "hidden" : "visible"}>
                <Composer
                  codex={isTauri() ? { on: useCodexEngine, signedOut: codexSignedOut, name: codex.titles[codex.profile], open: () => setSettingsPage("providers"),
                    models: codex.models, model: codex.model, effort: codex.effort, onEffort: codex.setEffort,
                    choose: id => { codex.setModelId(id); codex.setEngine("codex"); }, leave: () => codex.setEngine("opencode") } : undefined}
                  key={activeSessionId}
                  answering={answering} limitUntil={limitUntil}
                  history={counts.history}
                  quotes={quoteDrafts[activeSessionId] ?? []} onQuotes={updateQuotes} focusQuote={focusQuote}
                  draft={drafts[activeSessionId] ?? ""}
                  setDraft={setDraft}
                  suggestion={suggestions[activeSessionId]}
                  projectOpen={!!root}
                  listFiles={root && connected ? listFiles : undefined}
                  onCommand={runCommand}
                  custom={custom} onCommands={refreshOpen}
                  canUndo={!!root && connected && !activeProject?.sessions.some(s => workingSessions.includes(s.id))}
                  access={access}
                  onAccessChange={askAccess}
                  away={awayNext[activeSessionId]}
                  onAway={!useCodexEngine && root && place(root) && connected && provider.local ? () => { if (awayNext[activeSessionId]) setAway(); else setAwayAsk(true); } : undefined}
                  provider={provider}
                  busy={workingSessions.includes(activeSessionId) || restoring || updates.installing}
                  working={workingSessions.includes(activeSessionId)}
                  onStop={() => stopSession(activeSessionId)}
                  queued={(queued[activeSessionId] ?? []).map(q => ({ text: q.text, files: (q.files?.length ?? 0) + (q.images?.length ?? 0), quotes: q.quotes?.length ?? 0 }))}
                  onEditQueued={editQueued}
                  onRaiseQueued={(index) => setQueued(prev => raiseQueued(prev, activeSessionId, index))}
                  onClearQueue={() => setQueued(prev => { const next = { ...prev }; delete next[activeSessionId]; return next; })}
                  onRemoveQueued={(index) => setQueued(prev => removeQueued(prev, activeSessionId, index))}
                  openProviders={() => setSettingsPage("providers")}
                  variant={variant}
                  onVariantChange={setVariant}
                  chat={activeSessionId}
                  held={!!queued[activeSessionId]?.[0]?.held}
                  onReleaseQueue={() => setQueued(prev => releaseQueue(prev, activeSessionId))}
                  onFiles={saved => { if (!activeProjectId) createProject(t("chats"), activeSessionId); void saved.then(ok => { if (!ok) setUnsaved(true); }); }}
                  onPrepare={() => loadFiles(filesIn(blocksBySession[activeSessionId]))}
                  onSend={(text, historyText, images, files) => {
                    const hours = root && place(root) && provider.local && !workingSessions.includes(activeSessionId) ? awayNext[activeSessionId] : undefined;
                    // Reading the files took a moment, so the newest state of the chat is used.
                    const sent = sendNow.current(text, historyText, undefined, images, undefined, hours ? { ...here, away: hours } : here, files);
                    if (sent) setAway();
                    return sent;
                  }}
                />
              </Activity>
            </div>

            {panelOpen && (
              <aside className="side-panel">
                <div className="sp-head">
                  {root && connected ? <div className="sp-tabs" role="group" aria-label={t("sessionDetails")}>
                    <button type="button" aria-pressed={!gitOpen} onClick={() => setGitOpen(false)}>{t("filesLabel")}</button>
                    <button type="button" aria-pressed={gitOpen} onClick={() => setGitOpen(true)}>{t("gitTab")}</button>
                  </div> : <span className="sp-title">{t("sessionDetails")}</span>}
                  <button type="button" className="x" onClick={() => setPanelOpen(false)} aria-label={t("closePanel")}>
                    <X size={14} />
                  </button>
                </div>
                {root && connected && gitOpen ? <GitPanel key={root} root={root} revision={revision} onNote={addQuote} /> : <>
                {lastChanges && <ChangeList changes={lastChanges} />}
                {root && connected && <FileBrowser key={root} root={root} revision={revision} changes={lastChanges} />}</>}
                {!connected && !restoring && isTauri() && !place(root) && <button className="set-btn panel-folder" onClick={() => pickFolder(activeProjectId || undefined)}>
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
        <p>{blocked ? t("stopAgentFirst") : t("removeProjectChats")}</p>
        {removing.root && <code>{removing.root}</code>}
        <footer>
          <button className="set-btn" autoFocus onClick={() => setRemoveId("")}>{t("cancel")}</button>
          {!blocked && <button className="set-btn danger" onClick={confirmRemoval}>{t("removeProject")}</button>}
        </footer>
      </dialog>}
      {server && <ServerDialog start={server.start} onClose={() => setServer(undefined)}
        onPick={picked => { setServer(undefined); void pickFolder(server.target, picked); }} />}
      {fullFor && root && (place(root) || useCodexEngine) && <dialog className="remove-project" ref={fullDialog} aria-labelledby="full-title"
        onCancel={() => setFullFor("")}>
        <h3 id="full-title">{useCodexEngine ? codexFullTitle(lang) : t("fullServerTitle", { host: place(root)!.host })}</h3>
        <p>{useCodexEngine ? codexAccessHelp(lang)[2] : t("fullServerText")}</p>
        <footer>
          <button className="set-btn" autoFocus onClick={() => setFullFor("")}>{t("cancel")}</button>
          <button className="set-btn danger" onClick={() => { chooseAccess("autoaccept", fullFor); setFullFor(""); }}>{t("fullServerYes")}</button>
        </footer>
      </dialog>}
      {awayAsk && root && place(root) && <dialog className="remove-project" ref={awayDialog} aria-labelledby="away-title" onCancel={() => setAwayAsk(false)}>
        <h3 id="away-title">{t("awayTitle", { host: place(root)!.host })}</h3>
        <p>{t("awayText")}</p>
        <p>{t("awayRisk")}</p>
        <div className="away-hours" role="group" aria-label={t("awayMost")}>
          <span>{t("awayMost")}</span>
          {AWAY_HOURS.map(n => <button key={n} type="button" className="set-btn" aria-pressed={n === awayHours} onClick={() => setAwayHours(n)}>{t("awayHours", { n })}</button>)}
        </div>
        <footer>
          <button className="set-btn" autoFocus onClick={() => setAwayAsk(false)}>{t("cancel")}</button>
          <button className="set-btn primary" onClick={() => { setAway(awayHours); setAwayAsk(false); }}>{t("awayYes")}</button>
        </footer>
      </dialog>}
      {checked?.root && <CheckDialog key={checked.id} root={checked.root} check={checked.check} onClose={() => setCheckFor("")}
        onSave={check => { setProjects(ps => ps.map(p => p.id === checked.id ? { ...p, check } : p)); setCheckFor(""); }} />}
      {approval.dialog}
      {settingsPage && (
        <SettingsDialog
          codex={codex} engineLocked={working}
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
          hints={hints}
          onHintsChange={on => { setHintChoice(on); remember("neovan-hints", on ? "1" : "0"); }}
          onMotionChange={setMotion}
          sidebarOn={sideOpen}
          onSidebarChange={setSideOpen}
          skills={{ onChange: refreshCommands,
            project: activeProject && root ? { name: activeProject.name, skills: custom.filter(c => c.skill === "project") } : undefined }}
          tasks={{ tasks, working: workingSessions, onRun: startTask,
            // The task may have run while its form was open, so the change is made to the task as it is now.
            onSave: (task, form) => setTasks(all => all.some(old => old.id === task.id) ? all.map(old => old.id !== task.id ? old : form
              ? edited(old, { title: task.title, prompt: task.prompt, projectId: task.projectId, access: task.access, when: task.when })
              : { ...task, runs: old.runs }) : [...all, task]),
            onDelete: id => setTasks(all => all.filter(task => task.id !== id)),
            onOpen: (project, sid) => { openSession(project, sid); setSettingsPage(null); } }}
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
