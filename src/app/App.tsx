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
  const activeTitle = automationsOpen
    ? "Автоматизации"
    : activeProject.sessions.find((s) => s.id === activeSessionId)?.title ?? "Сессия";
  const blocks = blocksBySession[activeSessionId] ?? [];

  const setLastAssistantText = (sid: string, value: string) => {
    setBlocksBySession((m) => {
      const arr = [...(m[sid] ?? [])];
      arr[arr.length - 1] = { type: "assistant", text: value };
      return { ...m, [sid]: arr };
    });
  };

  const send = (text: string): boolean => {
    if (working) return false;
    const sid = activeSessionId;
    workingSession.current = sid;
    const history = [
      ...(blocksBySession[sid] ?? [])
        .filter((b): b is Extract<Block, { type: "user" } | { type: "assistant" }> =>
          b.type === "user" || b.type === "assistant",
        )
        .map((b) => ({ role: b.type, content: b.text })),
      { role: "user", content: text },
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
        setLastAssistantText(sid, "Добавьте ключ OpenCode в Настройки → Провайдеры — и чат начнёт отвечать по-настоящему.");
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
        if (!received) setLastAssistantText(sid, "— пустой ответ от модели.");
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
        setLastAssistantText(sid, `Провайдер вернул ошибку HTTP ${status}. Проверьте модель и ключи в настройках.`);
        finish();
        return;
      }
      saveKeys(records);
    }

    if (!received) {
      setLastAssistantText(
        sid,
        "Не удалось выполнить запрос: сохранённые ключи сейчас недоступны. Проверьте их в Настройки → Провайдеры — там есть кнопка «Проверить».",
      );
    }
    finish();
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
                project={activeProject}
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
