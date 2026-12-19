import { useState } from "react";
import {
  Bell,
  Cpu,
  FolderGit2,
  Info,
  Keyboard,
  Palette,
  Plug,
  Puzzle,
  Server,
  SlidersHorizontal,
  X,
  type LucideIcon,
} from "lucide-react";
import { THEMES } from "../../themes/themes";
import { models } from "../../data/mock";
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
  | "notifications"
  | "shortcuts"
  | "providers"
  | "models"
  | "extensions"
  | "projects"
  | "servers"
  | "about";

const GROUPS: { label: string; items: { id: PageId; label: string; icon: LucideIcon }[] }[] = [
  {
    label: "Приложение",
    items: [
      { id: "general", label: "Общие", icon: SlidersHorizontal },
      { id: "appearance", label: "Внешний вид", icon: Palette },
      { id: "notifications", label: "Уведомления", icon: Bell },
      { id: "shortcuts", label: "Клавиши", icon: Keyboard },
    ],
  },
  {
    label: "Сервер",
    items: [
      { id: "providers", label: "Провайдеры", icon: Plug },
      { id: "models", label: "Модели", icon: Cpu },
      { id: "extensions", label: "Расширения", icon: Puzzle },
      { id: "projects", label: "Проекты", icon: FolderGit2 },
      { id: "servers", label: "Серверы", icon: Server },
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
  onClose: () => void;
}

export default function SettingsDialog({ themeId, onThemeChange, onClose }: SettingsDialogProps) {
  const [page, setPage] = useState<PageId>("general");
  const [t, setT] = useState<Record<string, boolean>>({
    preview: true,
    auto: true,
    sound: false,
    compact: false,
    sidebar: true,
    motion: true,
    extBrowser: true,
  });
  const flip = (k: string) => setT((s) => ({ ...s, [k]: !s[k] }));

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
                    <Row name="Язык интерфейса" desc="Язык меню и подсказок">
                      <select className="set-select" defaultValue="ru">
                        <option value="ru">Русский</option>
                        <option value="en">English</option>
                      </select>
                    </Row>
                    <Row name="Предпросмотр ссылок" desc="Показывать превью веб-страниц в чате">
                      <Toggle on={t.preview} onClick={() => flip("preview")} />
                    </Row>
                    <Row name="Автопрокрутка" desc="Прокручивать чат к новым сообщениям">
                      <Toggle on={t.auto} onClick={() => flip("auto")} />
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
                      <select className="set-select" defaultValue="15">
                        <option value="13">13</option>
                        <option value="14">14</option>
                        <option value="15">15</option>
                        <option value="16">16</option>
                      </select>
                    </Row>
                    <Row name="Компактный режим" desc="Более плотные отступы">
                      <Toggle on={t.compact} onClick={() => flip("compact")} />
                    </Row>
                    <Row name="Показывать боковую панель" desc="Список проектов и сессий слева">
                      <Toggle on={t.sidebar} onClick={() => flip("sidebar")} />
                    </Row>
                    <Row name="Анимации" desc="Плавное раскрытие блоков в ленте">
                      <Toggle on={t.motion} onClick={() => flip("motion")} />
                    </Row>
                  </div>
                </>
              )}

              {page === "notifications" && (
                <>
                  <h3>Уведомления</h3>
                  <p className="sub">Когда и как приложение сообщает о завершении работы.</p>
                  <div className="set-group">
                    <Row name="Звук уведомлений">
                      <Toggle on={t.sound} onClick={() => flip("sound")} />
                    </Row>
                    <Row name="Только когда окно не в фокусе" desc="Не отвлекать во время работы в приложении">
                      <Toggle on={t.auto} onClick={() => flip("auto")} />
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
                  <div className="set-group">
                    <Row name="Anthropic" desc="Подключён">
                      <span className="status-dot" />
                      <button type="button" className="set-btn">Настроить</button>
                    </Row>
                    <Row name="OpenAI" desc="Не подключён">
                      <button type="button" className="set-btn primary">Подключить</button>
                    </Row>
                    <Row name="Google Gemini" desc="Не подключён">
                      <button type="button" className="set-btn primary">Подключить</button>
                    </Row>
                    <Row name="OpenRouter" desc="Не подключён">
                      <button type="button" className="set-btn primary">Подключить</button>
                    </Row>
                  </div>
                </>
              )}

              {page === "models" && (
                <>
                  <h3>Модели</h3>
                  <p className="sub">Модель по умолчанию для новых сессий.</p>
                  <div className="set-group">
                    <Row name="Модель по умолчанию">
                      <select className="set-select" defaultValue={models[0].id}>
                        {models.map((m) => (
                          <option key={m.id} value={m.id}>{m.name}</option>
                        ))}
                      </select>
                    </Row>
                    <Row name="Вариант по умолчанию" desc="Степень старания модели">
                      <select className="set-select" defaultValue="max">
                        <option value="max">Max</option>
                        <option value="high">High</option>
                        <option value="medium">Medium</option>
                      </select>
                    </Row>
                  </div>
                </>
              )}

              {page === "extensions" && (
                <>
                  <h3>Расширения</h3>
                  <p className="sub">Плагины и MCP-серверы, доступные агенту.</p>
                  <div className="set-group">
                    <Row name="web-browser" desc="Браузерные инструменты для агента">
                      <span className="status-dot" />
                      <Toggle on={t.extBrowser} onClick={() => flip("extBrowser")} />
                    </Row>
                    <Row name="notes" desc="Доступ к заметкам">
                      <button type="button" className="set-btn">Авторизоваться</button>
                    </Row>
                  </div>
                  <button type="button" className="set-btn primary">Добавить расширение</button>
                </>
              )}

              {page === "projects" && (
                <>
                  <h3>Проекты</h3>
                  <p className="sub">Проекты, открытые в приложении.</p>
                  <div className="set-group">
                    <Row name="my-app" desc="~/projects/my-app">
                      <span className="status-dot" />
                    </Row>
                    <Row name="website" desc="~/projects/website">
                      <span className="status-dot" />
                    </Row>
                    <Row name="scripts" desc="~/projects/scripts">
                      <span className="status-dot" />
                    </Row>
                  </div>
                </>
              )}

              {page === "servers" && (
                <>
                  <h3>Серверы</h3>
                  <p className="sub">Фоновый сервер приложения и его подключения.</p>
                  <div className="set-group">
                    <Row name="Локальный сервер" desc="Запущен · эта машина">
                      <span className="status-dot" />
                    </Row>
                  </div>
                  <button type="button" className="set-btn primary">Добавить сервер</button>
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
