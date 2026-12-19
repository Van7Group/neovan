import { useEffect, useState } from "react";
import {
  Cpu,
  FolderGit2,
  Info,
  Keyboard,
  Palette,
  Plug,
  SlidersHorizontal,
  X,
  type LucideIcon,
} from "lucide-react";
import { useLang, type Lang } from "../../app/i18n";
import { THEMES } from "../../themes/themes";
import { models, variants } from "../../data/mock";
import type { ProjectItem } from "../../types";
import { APP_VERSION, checkForUpdates, type UpdateCheck } from "../../app/updates";
import {
  OPENCODE_BASE_URL,
  httpFetch,
  loadKeys,
  maskKey,
  saveKeys,
  type KeyRecord,
} from "../../app/keys";

type PageId =
  | "general"
  | "appearance"
  | "shortcuts"
  | "providers"
  | "models"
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

function Toggle({ on, onClick }: { on: boolean; onClick: () => void }) {
  return <button type="button" aria-pressed={on} className={`switch${on ? " on" : ""}`} onClick={onClick} />;
}

interface SettingsDialogProps {
  themeId: string;
  onThemeChange: (id: string) => void;
  modelId: string;
  onModelChange: (id: string) => void;
  variant: string;
  onVariantChange: (v: string) => void;
  projects: ProjectItem[];
  autoScroll: boolean;
  onAutoScrollChange: (v: boolean) => void;
  fontSize: number;
  onFontSizeChange: (v: number) => void;
  compact: boolean;
  onCompactChange: (v: boolean) => void;
  motion: boolean;
  onMotionChange: (v: boolean) => void;
  sidebarOn: boolean;
  onSidebarChange: (v: boolean) => void;
  onClose: () => void;
}

export default function SettingsDialog({
  themeId,
  onThemeChange,
  modelId,
  onModelChange,
  variant,
  onVariantChange,
  projects,
  autoScroll,
  onAutoScrollChange,
  fontSize,
  onFontSizeChange,
  compact,
  onCompactChange,
  motion,
  onMotionChange,
  sidebarOn,
  onSidebarChange,
  onClose,
}: SettingsDialogProps) {
  const { t, lang, setLang } = useLang();
  const [page, setPage] = useState<PageId>("general");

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
        { id: "models", label: t("modelsPage"), icon: Cpu },
        { id: "projects", label: t("projectsPage"), icon: FolderGit2 },
      ],
    },
    {
      label: t("more"),
      items: [{ id: "about", label: t("about"), icon: Info }],
    },
  ];

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const [keys, setKeys] = useState<KeyRecord[]>(() => loadKeys());
  const [newKey, setNewKey] = useState("");
  const [keyMsg, setKeyMsg] = useState<string | null>(null);

  const persistKeys = (next: KeyRecord[]) => {
    setKeys(next);
    saveKeys(next);
  };

  const addKey = () => {
    const secret = newKey.trim();
    if (!secret) return;
    if (keys.some((k) => k.secret === secret)) {
      setKeyMsg(t("keyDuplicate"));
      return;
    }
    persistKeys([
      ...keys,
      { secret, addedAt: Date.now(), requests: 0, cooldownUntil: 0, disabled: false },
    ]);
    setNewKey("");
    setKeyMsg(t("keySaved"));
  };

  const testKey = async (index: number) => {
    const rec = keys[index];
    if (!rec) return;
    setKeyMsg(t("keyChecking", { key: maskKey(rec.secret) }));
    try {
      const res = await httpFetch(`${OPENCODE_BASE_URL}/models`, {
        headers: { Authorization: `Bearer ${rec.secret}` },
      });
      const next = [...keys];
      next[index] = { ...rec, lastStatus: res.status };
      if (res.status === 401 || res.status === 403) next[index].disabled = true;
      persistKeys(next);
      setKeyMsg(
        res.ok
          ? t("keyWorks", { key: maskKey(rec.secret) })
          : t("keyStatus", { key: maskKey(rec.secret), status: res.status }),
      );
    } catch (err) {
      setKeyMsg(
        t("keyNetwork", {
          key: maskKey(rec.secret),
          error: err instanceof Error ? err.message : String(err),
        }),
      );
    }
  };

  const keyStateText = (k: KeyRecord): string => {
    const bits = [t("requestsShort", { count: k.requests })];
    if (k.disabled) bits.push(t("keyDisabled"));
    else if (k.cooldownUntil > Date.now())
      bits.push(t("keyPaused", { seconds: Math.ceil((k.cooldownUntil - Date.now()) / 1000) }));
    else bits.push(t("keyReady"));
    bits.push(
      t("keyAdded", {
        date: new Date(k.addedAt).toLocaleDateString(lang === "ru" ? "ru-RU" : "en-US"),
      }),
    );
    return bits.join(" · ");
  };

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
    <div className="dialog-scrim" onClick={onClose}>
      <div className="settings-dialog" onClick={(e) => e.stopPropagation()} role="dialog" aria-modal="true">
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
                  onClick={() => setPage(id)}
                >
                  <Icon size={15} />
                  {label}
                </button>
              ))}
            </div>
          ))}
        </nav>

        <div className="settings-body">
          <div className="settings-body-head">
            <button type="button" className="x" onClick={onClose} aria-label={t("close")}>
              <X size={16} />
            </button>
          </div>
          <div className="settings-scroll">
            <div className="col">
              {page === "general" && (
                <>
                  <h3>{t("general")}</h3>
                  <p className="sub">{t("generalSub")}</p>
                  <div className="set-group">
                    <Row name={t("language")} desc={t("languageDesc")}>
                      <select
                        className="set-select"
                        value={lang}
                        onChange={(e) => setLang(e.target.value as Lang)}
                      >
                        <option value="en">English</option>
                        <option value="ru">Русский</option>
                      </select>
                    </Row>
                    <Row name={t("autoScroll")} desc={t("autoScrollDesc")}>
                      <Toggle on={autoScroll} onClick={() => onAutoScrollChange(!autoScroll)} />
                    </Row>
                  </div>
                </>
              )}

              {page === "appearance" && (
                <>
                  <h3>{t("appearance")}</h3>
                  <p className="sub">{t("appearanceSub", { count: THEMES.length })}</p>
                  <div className="theme-grid">
                    {THEMES.map((th) => (
                      <button
                        key={th.id}
                        type="button"
                        className={`theme-card${th.id === themeId ? " active" : ""}`}
                        onClick={() => onThemeChange(th.id)}
                      >
                        <span className="theme-swatch" style={{ background: th.neutral }}>
                          <i style={{ background: th.primary }} />
                          <i style={{ background: th.ink }} />
                        </span>
                        <span className="theme-name">{th.name}</span>
                      </button>
                    ))}
                  </div>
                  <div className="set-group" style={{ marginTop: 18 }}>
                    <Row name={t("fontSizeChat")}>
                      <select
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
                      <Toggle on={compact} onClick={() => onCompactChange(!compact)} />
                    </Row>
                    <Row name={t("showSidebarRow")} desc={t("showSidebarDesc")}>
                      <Toggle on={sidebarOn} onClick={() => onSidebarChange(!sidebarOn)} />
                    </Row>
                    <Row name={t("animations")} desc={t("animationsDesc")}>
                      <Toggle on={motion} onClick={() => onMotionChange(!motion)} />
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

              {page === "providers" && (
                <>
                  <h3>{t("providers")}</h3>
                  <p className="sub">{t("providersSub")}</p>
                  <div className="set-group">
                    <Row
                      name="OpenCode"
                      desc={
                        keys.length
                          ? t("savedKeysCount", { count: keys.length })
                          : t("addKeyHint")
                      }
                    >
                      <span
                        className="status-dot"
                        style={keys.some((k) => !k.disabled) ? undefined : { background: "var(--faint)" }}
                      />
                    </Row>
                    {keys.map((k, i) => (
                      <Row key={i} name={t("keyLabel", { key: maskKey(k.secret) })} desc={keyStateText(k)}>
                        <button type="button" className="set-btn" onClick={() => void testKey(i)}>
                          {t("test")}
                        </button>
                        <button
                          type="button"
                          className="set-btn"
                          onClick={() => persistKeys(keys.filter((_, j) => j !== i))}
                        >
                          {t("delete")}
                        </button>
                      </Row>
                    ))}
                    <Row name={t("newKey")} desc={t("newKeyDesc")}>
                      <input
                        className="key-input"
                        value={newKey}
                        onChange={(e) => setNewKey(e.target.value)}
                        placeholder="sk-…"
                        autoComplete="off"
                        spellCheck={false}
                        onKeyDown={(e) => {
                          if (e.key === "Enter") addKey();
                        }}
                      />
                      <button
                        type="button"
                        className="set-btn primary"
                        disabled={!newKey.trim()}
                        onClick={addKey}
                      >
                        {t("add")}
                      </button>
                    </Row>
                  </div>
                  {keyMsg && <p className="set-note">{keyMsg}</p>}
                </>
              )}

              {page === "models" && (
                <>
                  <h3>{t("modelsPage")}</h3>
                  <p className="sub">{t("modelsSub")}</p>
                  <div className="set-group">
                    <Row name={t("defaultModel")}>
                      <select
                        className="set-select"
                        value={modelId}
                        onChange={(e) => onModelChange(e.target.value)}
                      >
                        {models.map((m) => (
                          <option key={m.id} value={m.id}>{m.name}</option>
                        ))}
                      </select>
                    </Row>
                    <Row name={t("defaultVariant")} desc={t("defaultVariantDesc")}>
                      <select
                        className="set-select"
                        value={variant}
                        onChange={(e) => onVariantChange(e.target.value)}
                      >
                        {variants.map((v) => (
                          <option key={v} value={v}>{v}</option>
                        ))}
                      </select>
                    </Row>
                  </div>
                </>
              )}

              {page === "projects" && (
                <>
                  <h3>{t("projectsPage")}</h3>
                  <p className="sub">{t("projectsSub")}</p>
                  <div className="set-group">
                    {projects.map((p) => (
                      <Row key={p.id} name={p.name} desc={t("sessionsCount", { count: p.sessions.length })}>
                        <span className="status-dot" style={{ background: p.dot }} />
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
                    <Row name={t("version")}><span className="kbd">{APP_VERSION} · ui-only</span></Row>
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
