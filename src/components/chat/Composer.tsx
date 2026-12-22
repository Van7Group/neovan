import { QuoteEditor } from "./Quotes";
import type { Quote } from "../../app/quotes";
import { type RefObject, useEffect, useRef, useState } from "react";
import { ArrowUp, Check, ShieldCheck, ShieldAlert, FileText, Plus, Search, X } from "lucide-react";
import { attachmentPrompt, canReadAttachment } from "../../app/attachments";
import { agents } from "../../data/mock";
import { DropMenu, PickButton } from "../ui/controls";
import { useLang } from "../../app/i18n";

import { sourceName, effortOptions } from "../../app/provider";
import type { Provider } from "../../app/useProvider";

import type { PermissionMode } from "../../app/access";

type MenuKind = "access" | "agent" | "model" | "variant" | null;

interface ComposerProps {
  previous: string;
  quotes: Quote[];
  focusQuote: RefObject<string>;
  onQuotes: (items: Quote[]) => void;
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

export default function Composer({
  previous, draft, quotes, focusQuote, onQuotes,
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
  const modes = {
    prompt: [t("askFirst"), t("askDesc")],
    edits: [t("autoEdit"), t("autoDesc")],
    autoaccept: [t("allowEverything"), t("fullDesc")],
  };
  const showAccess = projectOpen;
  const unavailable = (pause?: { until: number; estimated?: boolean }) => pause
    ? t(pause.estimated ? "localPause" : "pausedUntil", {
      time: new Date(pause.until).toLocaleString(lang),
    }) : t("unavailable");
  const { models, selected, connections, loading } = provider;
  const team = agent === "Orchestrator" ? provider.team : undefined;
  const variants = effortOptions(selected);
  const hasSource = provider.local || connections.length > 0;
  const [query, setQuery] = useState("");
  // The same model list serves the chat and both Orchestrator roles.
  const [role, setRole] = useState<"lead" | "worker">();
  const current = team && role ? team[role].value : selected?.value;
  const chooseModel = (value?: string) => {
    if (team && role) provider.chooseTeam(role, value);
    else if (value) provider.selectModel(value);
    setMenu(null);
  };
  const modelName = provider.engineStage ? t(provider.engineStage) : selected ? selected.name + (provider.local ? "" : " (" + sourceName(selected) + ")") + (selected.ready ? "" : ", " + unavailable(selected.pause))
    : t(!hasSource ? "missingKey" : models.length ? "chooseModel" : loading ? "checking" : "noModels");
  // Paid models of a connected provider are one click away, never mixed in by surprise.
  const paid = models.some(m => m.free === false);
  const [freeOnly, setFreeOnly] = useState(true);
  const hasFree = models.some(m => m.free !== false);
  const matches = models.filter(m => (!hasFree || !freeOnly || m.free !== false) &&
    [m.id, m.name, sourceName(m)].join(" ").toLowerCase().includes(query.trim().toLowerCase())
  );
  const [files, setFiles] = useState<File[]>([]);
  const [menu, setMenu] = useState<MenuKind>(null);
  useEffect(() => { if (busy || !showAccess) setMenu(m => m === "access" ? null : m); }, [busy, showAccess]);
  const taRef = useRef<HTMLTextAreaElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!menu) return;
    const escape = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !event.isComposing) setMenu(null);
    };
    window.addEventListener("keydown", escape);
    return () => window.removeEventListener("keydown", escape);
  }, [menu]);

  const toggle = (m: MenuKind) => setMenu(menu === m ? null : m);

  const addFiles = (picked: FileList | null) => {
    if (!picked?.length) return;
    const added = Array.from(picked);
    setFiles((prev) => {
      const seen = new Set(prev.map((f) => `${f.name}:${f.size}`));
      return [...prev, ...added.filter(f => {
        const id = f.name + ":" + f.size;
        if (seen.has(id)) return false;
        seen.add(id);
        return true;
      })];
    });
  };

  const removeFile = (index: number) => setFiles((prev) => prev.filter((_, i) => i !== index));

  const reading = useRef(false);
  const [preparing, setPreparing] = useState(false);
  const empty = !draft.trim() && !files.length && !quotes.some(q => q.comment.trim());
  const send = async () => {
    if (busy || reading.current) return;
    const text = draft.trim();
    if (empty) return;

    if (!selected?.ready) {
      if (!hasSource || !models.length) openProviders();
      else { setQuery(""); setRole(team ? "lead" : undefined); setMenu("model"); }
      return;
    }
    const display = text || (files.length ? t("attachedFiles") : "");
    let history = display;
    if (files.length > 0) {
      reading.current = true;
      setPreparing(true);
      try {
        const label = t("attachedFilesList", { names: files.map(f => f.name).join(", ") });
        history = await attachmentPrompt(text, label, files);
        if (!taRef.current) return;
      } finally {
        reading.current = false;
        setPreparing(false);
      }
    }

    if (onSend(display, history === display ? undefined : history)) {
      setDraft("");
      if (quotes.length) onQuotes([]);
      setFiles([]);
      taRef.current?.focus();
    }
  };

  return (
    <div className="composer-wrap">
      <div className="composer-col">
        <div className="composer">
          {quotes.length > 0 && <QuoteEditor quotes={quotes} onQuotes={onQuotes} focusQuote={focusQuote}
            busy={preparing} send={() => void send()} />}
          {files.length > 0 && (
            <div className="attach-row">
              {files.map((f, i) => (
                <span key={`${f.name}-${f.size}-${i}`} className="attach-chip" title={f.name}>
                  <FileText size={13} />
                  <span className="attach-name">{f.name}</span>
                  {!canReadAttachment(f) && <small>{t("nameOnly")}</small>}
                  <button
                    type="button"
                    disabled={preparing} onClick={() => removeFile(i)}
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
            readOnly={preparing}
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            placeholder={t("askSomething")}
            rows={1}
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing || preparing) return;
              if (e.key === "ArrowUp" && !draft && previous && !e.repeat &&
                  !e.altKey && !e.ctrlKey && !e.shiftKey && !e.metaKey) {
                e.preventDefault();
                setDraft(previous);
                return;
              }
              if (e.key === "Enter" && !e.shiftKey) {
                e.preventDefault();
                void send();
              }
            }}
          />
          <div className={team ? "composer-row team-row" : "composer-row"}>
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
              className="plus-btn" disabled={preparing}
              aria-label={t("attachFiles")}
              title={t("attachFiles")}
              onClick={() => fileRef.current?.click()}
            >
              <Plus size={17} />
            </button>
            {hasSource && <button type="button" className="connection-chip" onClick={openProviders} title={t("providers")}>
              {provider.local ? provider.profile ? "ACP " + provider.profile : "ACP" : "API"}
            </button>}
            {(!provider.local || projectOpen) && <PickButton label={agent} open={menu === "agent"} onClick={() => toggle("agent")} />}
            {team ? <div className="team-models">
              {(["lead", "worker"] as const).map(who => <PickButton key={who} model
                label={t(who === "lead" ? "teamLead" : "teamWorker", { name: team[who].name.replace(/^OpenCode API \/ /, "") })}
                open={menu === "model" && role === who} onClick={() => {
                  setQuery("");
                  setRole(who);
                  setMenu(menu === "model" && role === who ? null : "model");
                }} />)}
            </div>
              : <PickButton model label={modelName} open={menu === "model"} onClick={() => {
              setQuery("");
              setRole(undefined);
              if (!hasSource) openProviders();
              else toggle("model");
            }} />}
            {!provider.local && variants.length > 1 && <PickButton label={variant} open={menu === "variant"} onClick={() => toggle("variant")} />}
            {showAccess && <button type="button" className="pick-btn access-toggle" data-mode={access}
              disabled={busy} aria-expanded={menu === "access"} onKeyDown={e => { if (e.key === "Escape") setMenu(null); }} title={modes[access][1]}
              onClick={() => toggle("access")}>
              {access === "autoaccept" ? <ShieldAlert size={14} /> : <ShieldCheck size={14} />}
              <span>{modes[access][0]}</span>
            </button>}
            {showAccess && !busy && menu === "access" && (
              <div className="drop-menu access-menu" onKeyDown={e => { if (e.key === "Escape") setMenu(null); }}>
                <p>{t("accessNote")}</p>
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
              disabled={busy || preparing || empty}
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
                if (!e.nativeEvent.isComposing && e.key === "Enter" && e.target instanceof HTMLInputElement) {
                  const first = query.trim() ? matches.find(m => m.ready && m.free !== false) : undefined;
                  if (first) chooseModel(first.value);
                }
              }}>
                <label className="pv-search"><Search size={15} />
                  <input autoFocus value={query} onChange={e => setQuery(e.target.value)} placeholder={t("searchModel")} />
                </label>
                {paid && hasFree && <div className="source-switch model-filter">
                  <button type="button" aria-pressed={freeOnly} onClick={() => setFreeOnly(true)}>{t("onlyFree")}</button>
                  <button type="button" aria-pressed={!freeOnly} onClick={() => setFreeOnly(false)}>{t("allModels")}</button>
                </div>}
                <div className="model-results">
                  {team && role && !query && <button type="button" onClick={() => chooseModel()}>
                    <span>{t("teamAuto")}</span>
                    {!provider.teamChoice[role] && <Check size={14} />}
                  </button>}
                  {matches.map(m => (
                    <button key={m.value} type="button" disabled={!m.ready} title={m.id} onClick={() => {
                      chooseModel(m.value); taRef.current?.focus();
                    }}>
                      <span>{m.name}</span>
                      <small>{m.free === undefined ? sourceName(m) : t(m.free ? "freeTag" : "paidTag")}{!m.ready && ", " + unavailable(m.pause)}</small>
                      {m.value === current && (!team || !role || !!provider.teamChoice[role]) && <Check size={14} />}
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
