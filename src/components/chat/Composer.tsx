import { useEffect, useRef, useState } from "react";
import { ArrowUp, Check, ShieldCheck, ShieldAlert, FileText, Plus, Search, X } from "lucide-react";
import { agents } from "../../data/mock";
import { DropMenu, PickButton } from "../ui/controls";
import { useLang } from "../../app/i18n";

import { sourceName, effortOptions } from "../../app/provider";
import type { Provider } from "../../app/useProvider";

import type { PermissionMode } from "../../app/access";

type MenuKind = "access" | "agent" | "model" | "variant" | null;

interface ComposerProps {
  draft: string;
  setDraft: (value: string) => void;
  agent: string;
  projectOpen: boolean;
  access: PermissionMode;
  onAccessChange: (mode: PermissionMode) => void;
  provider: Provider;
  busy: boolean;
  openProviders: () => void;
  variant: string;
  onAgentChange: (v: string) => void;
  onVariantChange: (v: string) => void;
  onSend: (text: string, historyText?: string) => boolean;
}

const TEXT_EXT = /\.(txt|md|json|ts|tsx|js|jsx|css|csv|html|xml|yml|yaml|toml|py|rs|go|java|c|cpp|h|sh|ps1)$/i;
const MAX_TEXT_FILE = 100_000;
const MAX_TEXT_CHARS = 8_000;

function isTextFile(file: File): boolean {
  return file.type.startsWith("text/") || TEXT_EXT.test(file.name);
}

export default function Composer({
  draft,
  setDraft,
  agent,
  projectOpen,
  access,
  onAccessChange,
  provider,
  busy,
  openProviders,
  variant,
  onAgentChange,
  onVariantChange,
  onSend,
}: ComposerProps) {
  const { t, lang } = useLang();
  const ru = lang === "ru";
  const modes = {
    prompt: [ru ? "Спрашивать" : "Ask first", ru ? "Проверять доступ к данным, правки и команды." : "Review data access, edits and commands."],
    edits: [ru ? "Автоправки" : "Auto edits", ru ? "Читать и менять файлы автоматически. Спрашивать перед командами." : "Read and edit files automatically. Ask before commands."],
    autoaccept: ["Full Access", ru ? "Файлы и команды без запросов. Команды могут менять данные за пределами проекта с вашими правами." : "Allow files and commands without prompts. Commands can change files outside this project with your privileges."],
  };
  const showAccess = projectOpen && agent === "Build";
  const unavailable = (pause?: { until: number; estimated?: boolean }) => pause
    ? t(pause.estimated ? "localPause" : "pausedUntil", {
      time: new Date(pause.until).toLocaleString(lang === "ru" ? "ru-RU" : "en-US"),
    }) : t("unavailable");
  const { models, selected, connections, loading } = provider;
  const variants = effortOptions(selected);
  const hasSource = provider.local || connections.length > 0;
  const [query, setQuery] = useState("");
  const modelName = selected ? selected.name + (provider.local ? "" : " (" + sourceName(selected) + ")") + (selected.ready ? "" : ", " + unavailable(selected.pause))
    : t(!hasSource ? "missingKey" : models.length ? "chooseModel" : loading ? "checking" : "noModels");
  const matches = models.filter(m =>
    [m.id, m.name, sourceName(m)].join(" ").toLowerCase().includes(query.trim().toLowerCase())
  );
  const [files, setFiles] = useState<File[]>([]);
  const [menu, setMenu] = useState<MenuKind>(null);
  useEffect(() => { if (busy || !showAccess) setMenu(m => m === "access" ? null : m); }, [busy, showAccess]);
  const taRef = useRef<HTMLTextAreaElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  const toggle = (m: MenuKind) => setMenu(menu === m ? null : m);

  const addFiles = (picked: FileList | null) => {
    if (!picked?.length) return;
    setFiles((prev) => {
      const seen = new Set(prev.map((f) => `${f.name}:${f.size}`));
      return [...prev, ...Array.from(picked).filter((f) => !seen.has(`${f.name}:${f.size}`))];
    });
  };

  const removeFile = (index: number) => setFiles((prev) => prev.filter((_, i) => i !== index));

  const send = async () => {
    if (busy) return;
    const text = draft.trim();
    if (!text && files.length === 0) return;

    if (!selected?.ready) {
      if (!hasSource || !models.length) openProviders();
      else { setQuery(""); setMenu("model"); }
      return;
    }
    const display = text || t("attachedFiles");
    let history = display;
    if (files.length > 0) {
      const parts: string[] = [
        t("attachedFilesList", { names: files.map((f) => f.name).join(", ") }),
      ];
      for (const file of files) {
        if (isTextFile(file) && file.size <= MAX_TEXT_FILE) {
          try {
            const content = (await file.text()).slice(0, MAX_TEXT_CHARS);
            if (content) parts.push(`--- ${file.name} ---\n${content}`);
          } catch {
            // unreadable file: its name above is still sent
          }
        }
      }
      history = parts.join("\n\n");
    }

    if (onSend(display, history === display ? undefined : history)) {
      setDraft("");
      setFiles([]);
      taRef.current?.focus();
    }
  };

  return (
    <div className="composer-wrap">
      <div className="composer-col">
        <div className="composer">
          {files.length > 0 && (
            <div className="attach-row">
              {files.map((f, i) => (
                <span key={`${f.name}-${f.size}-${i}`} className="attach-chip" title={f.name}>
                  <FileText size={13} />
                  <span className="attach-name">{f.name}</span>
                  <button
                    type="button"
                    onClick={() => removeFile(i)}
                    aria-label={`${t("removeFilePrefix")} ${f.name}`}
                  >
                    <X size={12} />
                  </button>
                </span>
              ))}
            </div>
          )}
          <textarea
            ref={taRef}
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            placeholder={t("askSomething")}
            rows={2}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.shiftKey) {
                e.preventDefault();
                void send();
              }
            }}
          />
          <div className="composer-row">
            <input
              ref={fileRef}
              type="file"
              multiple
              hidden
              onChange={(e) => {
                addFiles(e.target.files);
                e.target.value = "";
              }}
            />
            <button
              type="button"
              className="plus-btn"
              aria-label={t("attachFiles")}
              title={t("attachFiles")}
              onClick={() => fileRef.current?.click()}
            >
              <Plus size={17} />
            </button>
            {agent === "Orchestrator" && <div className="team-hint">{ru
              ? "До двух агентов параллельно читают и правят заявленные файлы. Основной агент проверит результат и запросит разрешение на команды. Расход лимита выше."
              : "Up to two agents read and edit their assigned files in parallel. The lead checks the result and asks before commands. Uses extra requests."}</div>}
            {hasSource && <button type="button" className="connection-chip" onClick={openProviders} title={t("providers")}>
              {provider.local ? provider.profile ? "ACP #" + provider.profile : "ACP" : "API"}
            </button>}
            {(!provider.local || projectOpen) && <PickButton label={agent} open={menu === "agent"} onClick={() => toggle("agent")} />}
            <PickButton model label={modelName} open={menu === "model"} onClick={() => {
              setQuery("");
              if (!hasSource) openProviders();
              else toggle("model");
            }} />
            {!provider.local && variants.length > 1 && <PickButton label={variant} open={menu === "variant"} onClick={() => toggle("variant")} />}
            {showAccess && <button type="button" className="pick-btn access-toggle" data-mode={access}
              disabled={busy} aria-expanded={menu === "access"} onKeyDown={e => { if (e.key === "Escape") setMenu(null); }} title={modes[access][1]}
              onClick={() => toggle("access")}>
              {access === "autoaccept" ? <ShieldAlert size={14} /> : <ShieldCheck size={14} />}
              {modes[access][0]}
            </button>}
            {showAccess && !busy && menu === "access" && (
              <div className="drop-menu access-menu" onKeyDown={e => { if (e.key === "Escape") setMenu(null); }}>
                <p>{ru ? "Для текущей сессии и модели. При автоматическом доступе результаты сразу передаются модели." : "For this session and model. Automatic access sends tool results directly to the model."}</p>
                {(Object.keys(modes) as PermissionMode[]).map(mode => (
                  <button key={mode} type="button" aria-pressed={mode === access} onClick={() => {
                    onAccessChange(mode);
                    setMenu(null);
                  }}>
                    <span>{modes[mode][0]}<small>{modes[mode][1]}</small></span>
                    {mode === access && <Check size={14} className="check" />}
                  </button>
                ))}
              </div>
            )}
            <button
              type="button"
              className="send-btn"
              onClick={() => void send()}
              aria-label={t(selected?.ready ? "send" : hasSource ? "chooseModel" : "missingKey")}
              title={t(selected?.ready ? "send" : hasSource ? "chooseModel" : "missingKey")}
              disabled={busy || (!draft.trim() && files.length === 0)}
            >
              <ArrowUp size={16} strokeWidth={2.4} />
            </button>

            {menu === "agent" && (
              <DropMenu
                items={(provider.local && projectOpen ? [...agents, "Orchestrator"] : agents).map((a) => ({ label: a, active: a === agent }))}
                onPick={(label) => { onAgentChange(label); setMenu(null); }}
              />
            )}
            {menu === "model" && (
              <div className="drop-menu model-menu" onKeyDown={e => {
                if (e.key === "Escape") setMenu(null);
                if (e.key === "Enter" && e.target instanceof HTMLInputElement) {
                  const first = matches.find(m => m.ready);
                  if (first) { provider.selectModel(first.value); setMenu(null); }
                }
              }}>
                <label className="pv-search"><Search size={15} />
                  <input autoFocus value={query} onChange={e => setQuery(e.target.value)} placeholder={t("searchModel")} />
                </label>
                <div className="model-results">
                  {matches.map(m => (
                    <button key={m.value} type="button" disabled={!m.ready} title={m.id} onClick={() => {
                      provider.selectModel(m.value); setMenu(null); taRef.current?.focus();
                    }}>
                      <span>{m.name}</span>
                      <small>{sourceName(m)}{!m.ready && ", " + unavailable(m.pause)}</small>
                      {m.value === selected?.value && <Check size={14} />}
                    </button>
                  ))}
                  {!matches.length && <div className="palette-empty">{t(loading ? "checking" : query ? "noMatches" : "noModels")}</div>}
                </div>
                <button type="button" className="model-manage" onClick={() => { setMenu(null); openProviders(); }}>
                  {t("providers")}
                </button>
              </div>
            )}
            {menu === "variant" && (
              <DropMenu
                items={variants.map((v) => ({ label: v, active: v === variant }))}
                onPick={(label) => { onVariantChange(label); setMenu(null); }}
              />
            )}
          </div>
        </div>
      </div>
      {menu && <div className="drop-backdrop" onClick={() => setMenu(null)} />}
    </div>
  );
}
