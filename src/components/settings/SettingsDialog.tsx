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

const GROUPS: { label: string; items: { id: PageId; label: string; icon: LucideIcon }[] }[] = [
  {
    label: "Приложение",
    items: [
      { id: "general", label: "Общие", icon: SlidersHorizontal },
      { id: "appearance", label: "Внешний вид", icon: Palette },
      { id: "shortcuts", label: "Клавиши", icon: Keyboard },
    ],
  },
  {
    label: "Сервер",
    items: [
      { id: "providers", label: "Провайдеры", icon: Plug },
      { id: "models", label: "Модели", icon: Cpu },
      { id: "projects", label: "Проекты", icon: FolderGit2 },
    ],
  },
  {
    label: "Ещё",
    items: [{ id: "about", label: "О программе", icon: Info }],
  },
];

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
  const [page, setPage] = useState<PageId>("general");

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
      setKeyMsg("Такой ключ уже добавлен.");
      return;
    }
    persistKeys([
      ...keys,
      { secret, addedAt: Date.now(), requests: 0, cooldownUntil: 0, disabled: false },
    ]);
    setNewKey("");
    setKeyMsg("Ключ сохранён на этом устройстве.");
  };

  const testKey = async (index: number) => {
    const rec = keys[index];
    if (!rec) return;
    setKeyMsg(`Проверяем ключ ${maskKey(rec.secret)}…`);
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
          ? `Ключ ${maskKey(rec.secret)} работает.`
          : `Ключ ${maskKey(rec.secret)}: провайдер ответил ${res.status}.`,
      );
    } catch (err) {
      setKeyMsg(
        `Ключ ${maskKey(rec.secret)}: сеть недоступна (${err instanceof Error ? err.message : String(err)}).`,
      );
    }
  };

  const keyStateText = (k: KeyRecord): string => {
    const bits = [`${k.requests} запр.`];
    if (k.disabled) bits.push("отключён");
    else if (k.cooldownUntil > Date.now())
      bits.push(`пауза ${Math.ceil((k.cooldownUntil - Date.now()) / 1000)} c`);
    else bits.push("готов");
    bits.push(`добавлен ${new Date(k.addedAt).toLocaleDateString("ru-RU")}`);
    return bits.join(" · ");
  };

  const [upd, setUpd] = useState<UpdateCheck | "checking" | null>(null);
  const runUpdateCheck = async () => {
    setUpd("checking");
    setUpd(await checkForUpdates());
  };
  const updDesc = !upd
    ? "Проверка обращается к релизам на GitHub"
    : upd === "checking"
      ? "Проверяем…"
      : upd.status === "latest"
        ? `У вас последняя версия (${upd.version})`
        : upd.status === "available"
          ? `Доступна версия ${upd.version}`
          : upd.status === "none"
            ? "Релизов пока нет"
            : `Не удалось проверить (${upd.message})`;

  return (
    <div className="dialog-scrim" onClick={onClose}>
      <div className="settings-dialog" onClick={(e) => e.stopPropagation()} role="dialog" aria-modal="true">
        <nav className="settings-nav">
          <h2>Настройки</h2>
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
            <button type="button" className="x" onClick={onClose} aria-label="Закрыть">
              <X size={16} />
            </button>
          </div>
          <div className="settings-scroll">
            <div className="col">
              {page === "general" && (
                <>
                  <h3>Общие</h3>
                  <p className="sub">Основные параметры работы приложения.</p>
                  <div className="set-group">
                    <Row name="Автопрокрутка" desc="Прокручивать чат к новым сообщениям">
                      <Toggle on={autoScroll} onClick={() => onAutoScrollChange(!autoScroll)} />
                    </Row>
                  </div>
                </>
              )}

              {page === "appearance" && (
                <>
                  <h3>Внешний вид</h3>
                  <p className="sub">Тема оформления и плотность интерфейса. Темы: {THEMES.length} шт., портированы из открытого OpenCode (MIT).</p>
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
                    <Row name="Размер шрифта чата">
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
                    <Row name="Компактный режим" desc="Более плотные отступы">
                      <Toggle on={compact} onClick={() => onCompactChange(!compact)} />
                    </Row>
                    <Row name="Показывать боковую панель" desc="Список проектов и сессий слева">
                      <Toggle on={sidebarOn} onClick={() => onSidebarChange(!sidebarOn)} />
                    </Row>
                    <Row name="Анимации" desc="Плавное раскрытие блоков в ленте">
                      <Toggle on={motion} onClick={() => onMotionChange(!motion)} />
                    </Row>
                  </div>
                </>
              )}

              {page === "shortcuts" && (
                <>
                  <h3>Клавиши</h3>
                  <p className="sub">Горячие клавиши интерфейса.</p>
                  <div className="set-group">
                    <Row name="Командное меню" desc="Открыть палитру команд">
                      <span className="kbd">Ctrl+P</span>
                    </Row>
                    <Row name="Новая сессия">
                      <span className="kbd">Ctrl+N</span>
                    </Row>
                    <Row name="Боковая панель">
                      <span className="kbd">Ctrl+B</span>
                    </Row>
                    <Row name="Настройки">
                      <span className="kbd">Ctrl+,</span>
                    </Row>
                  </div>
                </>
              )}

              {page === "providers" && (
                <>
                  <h3>Провайдеры</h3>
                  <p className="sub">Подключения к моделям и сервисам. Ключи хранятся только на этом устройстве и никуда, кроме самого провайдера, не отправляются.</p>
                  <div className="set-group">
                    <Row
                      name="OpenCode"
                      desc={
                        keys.length
                          ? `Сохранено ключей: ${keys.length}`
                          : "Добавьте ключ OpenCode (Console/Go)"
                      }
                    >
                      <span
                        className="status-dot"
                        style={keys.some((k) => !k.disabled) ? undefined : { background: "var(--faint)" }}
                      />
                    </Row>
                    {keys.map((k, i) => (
                      <Row key={i} name={`Ключ ${maskKey(k.secret)}`} desc={keyStateText(k)}>
                        <button type="button" className="set-btn" onClick={() => void testKey(i)}>
                          Проверить
                        </button>
                        <button
                          type="button"
                          className="set-btn"
                          onClick={() => persistKeys(keys.filter((_, j) => j !== i))}
                        >
                          Удалить
                        </button>
                      </Row>
                    ))}
                    <Row name="Новый ключ" desc="Вставьте ключ и нажмите «Добавить». Можно добавить несколько ключей разных аккаунтов.">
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
                        Добавить
                      </button>
                    </Row>
                  </div>
                  {keyMsg && <p className="set-note">{keyMsg}</p>}
                </>
              )}

              {page === "models" && (
                <>
                  <h3>Модели</h3>
                  <p className="sub">Модель по умолчанию для новых сессий.</p>
                  <div className="set-group">
                    <Row name="Модель по умолчанию">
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
                    <Row name="Вариант по умолчанию" desc="Степень старания модели">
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
                  <h3>Проекты</h3>
                  <p className="sub">Проекты, открытые в приложении.</p>
                  <div className="set-group">
                    {projects.map((p) => (
                      <Row key={p.id} name={p.name} desc={`${p.sessions.length} сессий`}>
                        <span className="status-dot" style={{ background: p.dot }} />
                      </Row>
                    ))}
                  </div>
                </>
              )}

              {page === "about" && (
                <>
                  <h3>О программе</h3>
                  <p className="sub">
                    NeoVan — открытый визуальный клон интерфейса OpenCode. Темы и часть токенов оформления
                    взяты из MIT-проекта anomalyco/opencode (см. scripts/gen-themes.py). Функционал пока не подключён.
                  </p>
                  <div className="set-group">
                    <Row name="Версия"><span className="kbd">{APP_VERSION} · ui-only</span></Row>
                    <Row name="Обновления" desc={updDesc}>
                      {upd && upd !== "checking" && upd.status === "available" ? (
                        <a className="set-btn primary" href={upd.url} target="_blank" rel="noreferrer">
                          Открыть релиз
                        </a>
                      ) : (
                        <button
                          type="button"
                          className="set-btn"
                          onClick={() => void runUpdateCheck()}
                          disabled={upd === "checking"}
                        >
                          Проверить обновления
                        </button>
                      )}
                    </Row>
                    <Row name="Интерфейс"><span className="kbd">React + Vite + TypeScript</span></Row>
                    <Row name="Темы"><span className="kbd">{THEMES.length} шт. · из OpenCode (MIT)</span></Row>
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
