import { useEffect, useRef, useState } from "react";
import { X } from "lucide-react";
import Titlebar from "../components/layout/Titlebar";
import Sidebar from "../components/layout/Sidebar";
import SessionHeader from "../components/layout/SessionHeader";
import MessageList from "../components/chat/MessageList";
import Composer from "../components/chat/Composer";
import SettingsDialog from "../components/settings/SettingsDialog";
import { agents, initialProjects, models, variants } from "../data/mock";
import { DEFAULT_THEME_ID } from "../themes/themes";
import { autoUpdateDesktop, checkForUpdates, isTauri } from "./updates";
import {
  OPENCODE_BASE_URL,
  httpFetch,
  loadKeys,
  pickKeyIndex,
  saveKeys,
  type KeyRecord,
} from "./keys";
import type { Block, ProjectIcon, ProjectItem } from "../types";
import { LanguageProvider, useLang } from "./i18n";

const THEME_KEY = "neovan-theme";
const AUTOSCROLL_KEY = "neovan-autoscroll";
const FONT_SIZE_KEY = "neovan-font-size";
const COMPACT_KEY = "neovan-compact";
const MOTION_KEY = "neovan-motion";
const PROJECT_STYLE_KEY = "neovan-project-styles";

type StoredProjectStyles = Record<string, { icon: ProjectIcon; color: string }>;

function loadProjectStyles(): StoredProjectStyles {
  try {
    return JSON.parse(localStorage.getItem(PROJECT_STYLE_KEY) || "{}") as StoredProjectStyles;
  } catch {
    return {};
  }
}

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
  const [sideOpen, setSideOpen] = useState(true);
  const [panelOpen, setPanelOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [autoScroll, setAutoScroll] = useState(() => loadBool(AUTOSCROLL_KEY, true));
  const [compact, setCompact] = useState(() => loadBool(COMPACT_KEY, false));
  const [motion, setMotion] = useState(() => loadBool(MOTION_KEY, true));
  const [fontSize, setFontSize] = useState(() => {
    const v = Number(localStorage.getItem(FONT_SIZE_KEY));
    return v >= 13 && v <= 16 ? v : 15;
  });
  const [projects, setProjects] = useState<ProjectItem[]>(() => {
    const stored = loadProjectStyles();
    return initialProjects.map((p) =>
      stored[p.id] ? { ...p, icon: stored[p.id].icon, dot: stored[p.id].color } : p,
    );
  });
  const [activeProjectId, setActiveProjectId] = useState(initialProjects[0].id);
  const [activeSessionId, setActiveSessionId] = useState(initialProjects[0].sessions[0].id);
  const [blocksBySession, setBlocksBySession] = useState<Record<string, Block[]>>({});
  const [agent, setAgent] = useState(agents[0]);
  const [modelId, setModelId] = useState(models[0].id);
  const [variant, setVariant] = useState(variants[0]);
  const [working, setWorking] = useState(false);
  const [elapsed, setElapsed] = useState(0);
  const [themeId, setThemeId] = useState<string>(
    () => localStorage.getItem(THEME_KEY) || DEFAULT_THEME_ID,
  );
  const workingSession = useRef<string | null>(null);
  const [update, setUpdate] = useState<{ version: string; url: string } | null>(null);
  const [updateDismissed, setUpdateDismissed] = useState(false);
  const [desktopMsg, setDesktopMsg] = useState<string | null>(null);

  // Startup update check. Desktop: signed feed, downloads+installs+relaunches
  // automatically. Browser/dev: informational GitHub check only.
  useEffect(() => {
    const timer = setTimeout(() => {
      void (async () => {
        if (isTauri()) {
          const handled = await autoUpdateDesktop((text) => setDesktopMsg(text), lang);
          if (handled) return;
        }
        const r = await checkForUpdates();
        if (r.status === "available") setUpdate({ version: r.version, url: r.url });
      })();
    }, 1500);
    return () => clearTimeout(timer);
  }, []);

  useEffect(() => {
    document.documentElement.dataset.theme = themeId;
    localStorage.setItem(THEME_KEY, themeId);
  }, [themeId]);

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
      e.preventDefault();
    };
    document.addEventListener("contextmenu", onContextMenu);
    return () => document.removeEventListener("contextmenu", onContextMenu);
  }, []);

  useEffect(() => {
    if (!working) return;
    setElapsed(0);
    const id = setInterval(() => setElapsed((s) => s + 1), 1000);
    return () => clearInterval(id);
  }, [working]);

  const activeProject = projects.find((p) => p.id === activeProjectId) ?? projects[0];
  const activeTitle =
    activeProject.sessions.find((s) => s.id === activeSessionId)?.title ?? t("sessionFallback");
  const blocks = blocksBySession[activeSessionId] ?? [];

  // Rough context estimate: ~4 chars per token (label only, not a bill).
  const contextTokens = Math.round(
    blocks.reduce((sum, b) => sum + ("text" in b ? b.text.length : 0), 0) / 4,
  );
  const contextLabel =
    contextTokens < 1000 ? String(contextTokens) : `${(contextTokens / 1000).toFixed(1)}k`;

  const setLastAssistantText = (sid: string, value: string) => {
    setBlocksBySession((m) => {
      const arr = [...(m[sid] ?? [])];
      arr[arr.length - 1] = { type: "assistant", text: value };
      return { ...m, [sid]: arr };
    });
  };

  const send = (text: string, historyText?: string): boolean => {
    if (working) return false;
    const sid = activeSessionId;
    workingSession.current = sid;
    const history = [
      {
        role: "system",
        content: t("systemPrompt", { agent, variant }),
      },
      ...(blocksBySession[sid] ?? [])
        .filter((b): b is Extract<Block, { type: "user" } | { type: "assistant" }> =>
          b.type === "user" || b.type === "assistant",
        )
        .map((b) => ({ role: b.type, content: b.text })),
      { role: "user", content: historyText ?? text },
    ];
    setBlocksBySession((m) => ({
      ...m,
      [sid]: [
        ...(m[sid] ?? []),
        { type: "user", text },
        { type: "assistant", text: "" },
      ],
    }));
    setWorking(true);

    const records = loadKeys();
    if (!records.length) {
      setTimeout(() => {
        setLastAssistantText(sid, t("addKeyFirst"));
        setWorking(false);
        workingSession.current = null;
      }, 900);
      return true;
    }
    void streamWithKeys(sid, records, history);
    return true;
  };

  const streamWithKeys = async (
    sid: string,
    records: KeyRecord[],
    history: { role: string; content: string }[],
  ) => {
    let received = "";
    const finish = () => {
      setWorking(false);
      workingSession.current = null;
    };
    for (let attempt = 0; attempt < records.length; attempt++) {
      const idx = pickKeyIndex(records);
      if (idx < 0) break;
      const rec = records[idx];
      rec.requests++;

      let res: Response;
      try {
        res = await httpFetch(`${OPENCODE_BASE_URL}/chat/completions`, {
          method: "POST",
          headers: {
            Authorization: `Bearer ${rec.secret}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({ model: modelId, messages: history, stream: true }),
        });
      } catch {
        rec.cooldownUntil = Date.now() + 15_000;
        saveKeys(records);
        continue;
      }

      if (res.ok && res.body) {
        rec.lastStatus = res.status;
        saveKeys(records);
        try {
          const reader = res.body.getReader();
          const decoder = new TextDecoder();
          let buffer = "";
          for (;;) {
            const { done, value } = await reader.read();
            if (done) break;
            buffer += decoder.decode(value, { stream: true });
            const lines = buffer.split("\n");
            buffer = lines.pop() ?? "";
            for (const line of lines) {
              const t = line.trim();
              if (!t.startsWith("data:")) continue;
              const payload = t.slice(5).trim();
              if (payload === "[DONE]") continue;
              try {
                const json = JSON.parse(payload) as {
                  choices?: { delta?: { content?: string } }[];
                };
                const delta = json.choices?.[0]?.delta?.content ?? "";
                if (delta) {
                  received += delta;
                  setLastAssistantText(sid, received);
                }
              } catch {
                // partial SSE line
              }
            }
          }
        } catch {
          // connection dropped mid-stream — keep what we have
        }
        if (!received) setLastAssistantText(sid, t("emptyResponse"));
        finish();
        return;
      }

      const status = res.status;
      rec.lastStatus = status;
      try {
        await res.body?.cancel();
      } catch {
        // ignore
      }
      if (status === 429) {
        const ra = Number(res.headers.get("retry-after"));
        rec.cooldownUntil = Date.now() + (Number.isFinite(ra) && ra > 0 ? ra : 60) * 1000;
      } else if (status === 401 || status === 403) {
        rec.disabled = true;
      } else if (status >= 500) {
        rec.cooldownUntil = Date.now() + 15_000;
      } else {
        saveKeys(records);
        setLastAssistantText(sid, t("providerHttpError", { status }));
        finish();
        return;
      }
      saveKeys(records);
    }

    if (!received) {
      setLastAssistantText(sid, t("keysUnavailable"));
    }
    finish();
  };

  const newSession = () => {
    const id = `s-${Date.now()}`;
    const first = projects[0];
    setProjects((ps) =>
      ps.map((p) =>
        p.id === first.id
          ? { ...p, sessions: [...p.sessions, { id, title: t("newSession"), letter: "N" }] }
          : p,
      ),
    );
    setActiveProjectId(first.id);
    setActiveSessionId(id);
  };

  const openSession = (project: ProjectItem, sessionId: string) => {
    setActiveProjectId(project.id);
    setActiveSessionId(sessionId);
  };

  const changeProjectStyle = (projectId: string, icon: ProjectIcon, color: string) => {
    setProjects((ps) =>
      ps.map((p) => (p.id === projectId ? { ...p, icon, dot: color } : p)),
    );
    const stored = loadProjectStyles();
    stored[projectId] = { icon, color };
    localStorage.setItem(PROJECT_STYLE_KEY, JSON.stringify(stored));
  };

  const renameActiveSession = (title: string) => {
    setProjects((ps) =>
      ps.map((p) =>
        p.id !== activeProjectId
          ? p
          : {
              ...p,
              sessions: p.sessions.map((s) =>
                s.id === activeSessionId ? { ...s, title } : s,
              ),
            },
      ),
    );
  };

  const clearActiveSession = () => {
    if (working) return;
    setBlocksBySession((m) => {
      const next = { ...m };
      delete next[activeSessionId];
      return next;
    });
  };

  const deleteActiveSession = () => {
    if (working) return;
    const sid = activeSessionId;
    const pid = activeProjectId;
    setBlocksBySession((m) => {
      const next = { ...m };
      delete next[sid];
      return next;
    });
    const freshId = `s-${Date.now()}`;
    setProjects((ps) =>
      ps.map((p) => {
        if (p.id !== pid) return p;
        let sessions = p.sessions.filter((s) => s.id !== sid);
        if (sessions.length === 0) {
          sessions = [{ id: freshId, title: t("newSession"), letter: "N" }];
        }
        return { ...p, sessions };
      }),
    );
    const project = projects.find((p) => p.id === pid);
    const remaining = project?.sessions.filter((s) => s.id !== sid) ?? [];
    setActiveSessionId(remaining[0]?.id ?? freshId);
  };

  const paletteCommands: PaletteCommand[] = [
    { label: t("newSession"), hint: "Ctrl+N", run: newSession },
    { label: t("settings"), hint: "Ctrl+,", run: () => setSettingsOpen(true) },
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

  // Shortcuts listed in Settings -> Shortcuts.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!e.ctrlKey && !e.metaKey) return;
      const k = e.key.toLowerCase();
      if (k === "p") {
        e.preventDefault();
        setPaletteOpen((v) => !v);
      } else if (k === "b") {
        e.preventDefault();
        setSideOpen((v) => !v);
      } else if (k === "n") {
        e.preventDefault();
        newSession();
      } else if (e.code === "Comma") {
        e.preventDefault();
        setSettingsOpen(true);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
    // newSession reads current state setters only; handlers stay stable enough
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    <div
      className={`app${sideOpen ? "" : " no-side"}${compact ? " compact" : ""}${motion ? "" : " no-motion"}`}
    >
      <Titlebar sideOpen={sideOpen} onToggleSide={() => setSideOpen((v) => !v)} />
      <Sidebar
        projects={projects}
        activeSessionId={activeSessionId}
        onNewSession={newSession}
        onOpenSession={openSession}
        onOpenSettings={() => setSettingsOpen(true)}
        onProjectStyleChange={changeProjectStyle}
      />

      <div className="card-wrap">
        <div className="card">
          <div className="card-flex">
            <div className="card-main">
              <SessionHeader
                project={activeProject}
                title={activeTitle}
                contextLabel={contextLabel}
                panelOpen={panelOpen}
                onTogglePanel={() => setPanelOpen((v) => !v)}
                onRenameSession={renameActiveSession}
                onClearSession={clearActiveSession}
                onDeleteSession={deleteActiveSession}
                onProjectStyleChange={(icon, color) =>
                  changeProjectStyle(activeProject.id, icon, color)
                }
              />

              {(desktopMsg || (update && !updateDismissed)) && (
                <div className="update-banner">
                  <span>
                    {desktopMsg ?? t("updateAvailable", { version: update?.version ?? "" })}
                  </span>
                  {!desktopMsg && update && (
                    <>
                      <a href={update.url} target="_blank" rel="noreferrer">
                        {t("openRelease")}
                      </a>
                      <button type="button" onClick={() => setUpdateDismissed(true)} aria-label={t("close")}>
                        <X size={14} />
                      </button>
                    </>
                  )}
                </div>
              )}

              <MessageList
                blocks={blocks}
                working={working}
                elapsed={elapsed}
                autoScroll={autoScroll}
              />
              <Composer
                agent={agent}
                modelId={modelId}
                variant={variant}
                onAgentChange={setAgent}
                onModelChange={setModelId}
                onVariantChange={setVariant}
                onSend={send}
              />
            </div>

            {panelOpen && (
              <aside className="side-panel">
                <div className="sp-head">
                  <span className="sp-title">{t("sessionChanges")}</span>
                  <button type="button" className="x" onClick={() => setPanelOpen(false)} aria-label={t("closePanel")}>
                    <X size={14} />
                  </button>
                </div>
                <div className="sp-body">
                  {t("noFileChanges")}
                  <br />
                  {t("changesAppearHere")}
                </div>
              </aside>
            )}
          </div>
        </div>
      </div>

      {settingsOpen && (
        <SettingsDialog
          themeId={themeId}
          onThemeChange={setThemeId}
          modelId={modelId}
          onModelChange={setModelId}
          variant={variant}
          onVariantChange={setVariant}
          projects={projects}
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
          onClose={() => setSettingsOpen(false)}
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
