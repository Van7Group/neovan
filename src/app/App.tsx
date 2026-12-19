import { useEffect, useRef, useState } from "react";
import { X } from "lucide-react";
import Titlebar from "../components/layout/Titlebar";
import Sidebar from "../components/layout/Sidebar";
import SessionHeader from "../components/layout/SessionHeader";
import MessageList from "../components/chat/MessageList";
import Composer from "../components/chat/Composer";
import SettingsDialog from "../components/settings/SettingsDialog";
import { agents, initialProjects, models, seedBlocks, variants } from "../data/mock";
import { DEFAULT_THEME_ID } from "../themes/themes";
import { autoUpdateDesktop, checkForUpdates, isTauri } from "./updates";
import type { Block, ProjectItem } from "../types";

const THEME_KEY = "neovan-theme";

export default function App() {
  const [sideOpen, setSideOpen] = useState(true);
  const [panelOpen, setPanelOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [automationsOpen, setAutomationsOpen] = useState(false);
  const [projects, setProjects] = useState<ProjectItem[]>(initialProjects);
  const [activeProjectId, setActiveProjectId] = useState(initialProjects[0].id);
  const [activeSessionId, setActiveSessionId] = useState(initialProjects[0].sessions[0].id);
  const [blocksBySession, setBlocksBySession] = useState<Record<string, Block[]>>({
    welcome: seedBlocks,
  });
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
          const handled = await autoUpdateDesktop((text) => setDesktopMsg(text));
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

  // UI-only stub: shows the working indicator, then a placeholder reply.
  useEffect(() => {
    if (!working) return;
    setElapsed(0);
    const id = setInterval(() => setElapsed((s) => s + 1), 1000);
    const done = setTimeout(() => {
      const sid = workingSession.current;
      setWorking(false);
      workingSession.current = null;
      if (sid) {
        setBlocksBySession((m) => ({
          ...m,
          [sid]: [
            ...(m[sid] ?? []),
            { type: "assistant", text: "— заглушка интерфейса: ядро NeoVan ещё не подключено, поэтому отвечаю только как макет." },
          ],
        }));
      }
    }, 1400);
    return () => {
      clearInterval(id);
      clearTimeout(done);
    };
  }, [working]);

  const activeProject = projects.find((p) => p.id === activeProjectId) ?? projects[0];
  const activeTitle = automationsOpen
    ? "Автоматизации"
    : activeProject.sessions.find((s) => s.id === activeSessionId)?.title ?? "Сессия";
  const blocks = blocksBySession[activeSessionId] ?? [];

  const send = (text: string): boolean => {
    if (working) return false;
    workingSession.current = activeSessionId;
    setBlocksBySession((m) => ({
      ...m,
      [activeSessionId]: [...(m[activeSessionId] ?? []), { type: "user", text }],
    }));
    setWorking(true);
    return true;
  };

  const newSession = () => {
    const id = `s-${Date.now()}`;
    const first = projects[0];
    setProjects((ps) =>
      ps.map((p) =>
        p.id === first.id
          ? { ...p, sessions: [...p.sessions, { id, title: "Новая сессия", letter: "N" }] }
          : p,
      ),
    );
    setActiveProjectId(first.id);
    setActiveSessionId(id);
    setAutomationsOpen(false);
  };

  const openSession = (project: ProjectItem, sessionId: string) => {
    setActiveProjectId(project.id);
    setActiveSessionId(sessionId);
    setAutomationsOpen(false);
  };

  return (
    <div className={`app${sideOpen ? "" : " no-side"}`}>
      <Titlebar sideOpen={sideOpen} onToggleSide={() => setSideOpen((v) => !v)} />
      <Sidebar
        projects={projects}
        activeSessionId={activeSessionId}
        automationsOpen={automationsOpen}
        onNewSession={newSession}
        onOpenSession={openSession}
        onOpenAutomations={() => setAutomationsOpen(true)}
        onOpenSettings={() => setSettingsOpen(true)}
      />

      <div className="card-wrap">
        <div className="card">
          <div className="card-flex">
            <div className="card-main">
              <SessionHeader
                projectName={activeProject.name}
                title={activeTitle}
                panelOpen={panelOpen}
                onTogglePanel={() => setPanelOpen((v) => !v)}
              />

              {(desktopMsg || (update && !updateDismissed)) && (
                <div className="update-banner">
                  <span>
                    {desktopMsg ?? `Доступна новая версия NeoVan — ${update?.version}`}
                  </span>
                  {!desktopMsg && update && (
                    <>
                      <a href={update.url} target="_blank" rel="noreferrer">
                        Открыть релиз
                      </a>
                      <button type="button" onClick={() => setUpdateDismissed(true)} aria-label="Закрыть">
                        <X size={14} />
                      </button>
                    </>
                  )}
                </div>
              )}

              {automationsOpen ? (
                <div className="chat-scroll">
                  <div className="chat-col">
                    <div className="empty-chat">
                      Автоматизаций пока нет.
                      <br />
                      Запланированные задачи появятся здесь.
                    </div>
                  </div>
                </div>
              ) : (
                <>
                  <MessageList blocks={blocks} working={working} elapsed={elapsed} />
                  <Composer
                    agent={agent}
                    modelId={modelId}
                    variant={variant}
                    onAgentChange={setAgent}
                    onModelChange={setModelId}
                    onVariantChange={setVariant}
                    onSend={send}
                  />
                </>
              )}
            </div>

            {panelOpen && (
              <aside className="side-panel">
                <div className="sp-head">
                  <span className="sp-title">Изменения сессии</span>
                  <button type="button" className="x" onClick={() => setPanelOpen(false)} aria-label="Закрыть панель">
                    <X size={14} />
                  </button>
                </div>
                <div className="sp-body">
                  Файлы пока не изменены.
                  <br />
                  Изменения проекта появятся здесь.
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
          onClose={() => setSettingsOpen(false)}
        />
      )}
    </div>
  );
}
