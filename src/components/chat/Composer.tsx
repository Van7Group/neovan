import { QuoteEditor } from "./Quotes";
import type { Quote } from "../../app/quotes";
import { type RefObject, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { menuKeys } from "../ui/menuKeys";
import { Paperclip, Pencil, Quote as Quotation, ArrowUp, Check, ShieldCheck, ShieldAlert, FileText, ListPlus, MoonStar, Plus, Search, Square, X } from "lucide-react";
import { Lightbox } from "./Lightbox";
import { type AttachedFile, attachmentImages, attachmentPrompt, asFile, canReadAttachment, imageFile, isImageAttachment, MAX_IMAGES, readAttachments } from "../../app/attachments";
import type { ImagePart } from "../../app/protocols";
import { appCommand, type AppCommand, type CustomCommand, COMMANDS, complete, completion, matchFiles } from "../../app/commands";
import { Confirm } from "../ui/Confirm";
import { DropMenu, PickButton } from "../ui/controls";
import { useLang } from "../../app/i18n";

import { navigateHistory } from "../../app/sessions";
import { drafting } from "../../app/draftStore";
import { plainName, sourceName, effortName, effortOptions } from "../../app/provider";
import { byProvider } from "../../app/providerList";
import type { Provider } from "../../app/useProvider";

import type { PermissionMode } from "../../app/access";
import { priceHint, priceLabel } from "../../app/prices";
import { codexAccessHelp, codexAccessNames } from "../../app/codex";
import type { CodexModel } from "../../app/codexModels";

const RECENT_KEY = "neovan.recentModels";
function readRecent(): string[] {
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(RECENT_KEY) ?? "[]");
    return Array.isArray(saved) ? saved.filter((v): v is string => typeof v === "string").slice(0, 5) : [];
  } catch { return []; }
}

type MenuKind = "access" | "model" | "variant" | null;

function AttachmentThumb({ file, onZoom, large }: { file: File; onZoom?: (file: File) => void; large?: boolean }) {
  const [src, setSrc] = useState("");
  useEffect(() => {
    const url = URL.createObjectURL(file);
    setSrc(url);
    return () => URL.revokeObjectURL(url);
  }, [file]);
  if (!src) return <FileText size={13} />;
  const cls = large ? "attach-photo" : "attach-thumb";
  return onZoom
    ? <button type="button" className="thumb-btn" onClick={() => onZoom(file)}><img className={cls} src={src} alt={file.name} /></button>
    : <img className={cls} src={src} alt={file.name} />;
}

// Full-size preview of a pending photo, closed by the backdrop, the button or Escape.
function FileView({ file, onClose, closeLabel }: { file: File; onClose: () => void; closeLabel: string }) {
  const [src, setSrc] = useState("");
  useEffect(() => {
    const url = URL.createObjectURL(file);
    setSrc(url);
    return () => URL.revokeObjectURL(url);
  }, [file]);
  return <Lightbox src={src} alt={file.name} onClose={onClose} closeLabel={closeLabel} />;
}

interface ComposerProps {
  // Sent messages of this chat, oldest first, for Up/Down recall.
  history: string[];
  quotes: Quote[];
  focusQuote: RefObject<string>;
  onQuotes: (items: Quote[]) => void;
  draft: string;
  setDraft: (value: string) => void;
  suggestion?: string;
  projectOpen: boolean;
  // Paths for "@", missing without an open folder.
  listFiles?: () => Promise<string[]>;
  onCommand: (name: AppCommand) => void;
  canUndo: boolean;
  // Commands from the project's own files, and a request to read them again.
  custom: CustomCommand[];
  onCommands: () => void;
  access: PermissionMode;
  onAccessChange: (mode: PermissionMode) => void;
  // Only for a project on a server: the next message goes on there without this computer.
  away?: number;
  onAway?: () => void;
  provider: Provider;
  // Codex and its models. `on` says that the chosen model is one of them.
  codex?: { on: boolean; name?: string; signedOut: boolean; open: () => void; models: CodexModel[]; model?: CodexModel;
    effort: string; onEffort: (effort: string) => void; choose: (id: string) => void; leave: () => void };
  busy: boolean;
  // This chat is generating: the send button becomes Stop for it, and a
  // submitted message is queued for when the current reply finishes.
  working?: boolean;
  // The model that answers now when it is not the chosen one, and why.
  answering?: { name: string; why: string };
  // When the chosen model can answer again, if it is at its limit.
  limitUntil?: number;
  onStop?: () => void;
  // Messages waiting behind the running reply, oldest first, with how much comes along.
  queued?: { text: string; files: number; quotes: number }[];
  // Takes a message out of the queue and returns what belongs next to its text.
  onEditQueued?: (index: number) => { images?: string[]; files?: AttachedFile[] } | undefined;
  onRaiseQueued?: (index: number) => void;
  onClearQueue?: () => void;
  onRemoveQueued?: (index: number) => void;
  openProviders: () => void;
  variant: string;
  onVariantChange: (v: string) => void;
  onSend: (text: string, historyText?: string, images?: ImagePart[], files?: AttachedFile[]) => boolean;
  chat: string;
  // The queue is left from before a restart and waits for the user.
  held?: boolean;
  onReleaseQueue: () => void;
  // The attached files changed. Resolves to false when they could not be saved.
  onFiles: (saved: Promise<boolean>) => void;
  // Reads what the earlier messages of this chat need before the next one goes out.
  onPrepare: () => Promise<unknown>;
}

export default function Composer({
  history, draft, quotes, focusQuote, onQuotes,
  setDraft, suggestion,
  projectOpen, listFiles, onCommand, canUndo, custom, onCommands,
  access,
  onAccessChange, away, onAway,
  provider, codex: codexMenu,
  busy, working, answering, limitUntil, onStop, queued, onClearQueue, onRemoveQueued, onEditQueued, onRaiseQueued,
  openProviders,
  variant,
  onVariantChange,
  onSend, chat, held, onReleaseQueue, onFiles, onPrepare,
}: ComposerProps) {
  const { t, lang } = useLang();
  const codex = codexMenu?.on ? codexMenu : undefined;
  const modes = {
    prompt: [codex ? codexAccessNames(lang)[0] : t("askFirst"), codex ? codexAccessHelp(lang)[0] : t("askDesc")],
    edits: [codex ? codexAccessNames(lang)[1] : t("autoEdit"), codex ? codexAccessHelp(lang)[1] : t("autoDesc")],
    autoaccept: [codex ? codexAccessNames(lang)[2] : t("allowEverything"), codex ? codexAccessHelp(lang)[2] : t("fullDesc")],
  };
  const showAccess = projectOpen;
  const unavailable = (pause?: { until: number; estimated?: boolean }) => pause
    ? t(pause.estimated ? "localPause" : "pausedUntil", {
      time: new Date(pause.until).toLocaleString(lang),
    }) : t("unavailable");
  const { models, selected, connections, loading } = provider;
  // The effort of a Codex model is kept in the words of Codex, and "" is what the model itself takes.
  const codexEfforts = codex?.model?.efforts ?? [];
  const word = (level: string) => ["none", "minimal", "low", "medium", "high", "xhigh", "max", "ultra"].includes(level)
    ? t(effortName(level === "xhigh" ? "XHigh" : level[0].toUpperCase() + level.slice(1))) : t("effortAuto");
  const variants = codex ? codexEfforts.length ? ["", ...codexEfforts] : [] : provider.local ? [] : effortOptions(selected);
  const effort = codex ? codexEfforts.includes(codex.effort) ? codex.effort : "" : variant;
  const variantName = (level: string) => codex ? word(level) : t(effortName(level));
  const hasSource = provider.local || connections.length > 0;
  const engineStage = codex ? undefined : provider.engineStage;
  const [query, setQuery] = useState("");
  const current = codex ? undefined : selected?.value;
  const [recent, setRecent] = useState(readRecent);
  const chooseModel = (value?: string) => {
    if (value) {
      codexMenu?.leave();
      provider.selectModel(value);
      const next = [value, ...recent.filter(v => v !== value)].slice(0, 5);
      setRecent(next);
      try { localStorage.setItem(RECENT_KEY, JSON.stringify(next)); } catch { /* in memory */ }
    }
    setMenu(null);
  };
  const modelName = codex ? codex.model?.name ?? "Codex" : provider.engineStage ? t(provider.engineStage) : selected ? plainName(selected.name) + (provider.local ? "" : " (" + sourceName(selected) + ")") + (selected.ready ? "" : ", " + unavailable(selected.pause))
    : t(!hasSource ? "missingKey" : models.length ? "chooseModel" : loading ? "checking" : "noModels");
  // Paid models of a connected provider are one click away, never mixed in by surprise.
  const paid = models.some(m => m.free === false);
  const [freeOnly, setFreeOnly] = useState(true);
  const hasFree = models.some(m => m.free !== false);
  const groups = byProvider(models.filter(m => (!hasFree || !freeOnly || m.free !== false) &&
    [m.id, m.name, sourceName(m)].join(" ").toLowerCase().includes(query.trim().toLowerCase())
  ));
  const matches = groups.flat();
  const codexModels = (codexMenu?.models ?? []).filter(m => ["codex", m.id, m.name].join(" ").toLowerCase().includes(query.trim().toLowerCase()));
  // Known names on top while nothing is typed. With one or two models the list itself is short enough.
  const known = query.trim() || matches.length < 6 ? [] : recent.flatMap(value => matches.find(m => m.value === value) ?? []);
  const files = useSyncExternalStore(drafting.subscribe, () => drafting.of(chat));
  const preparing = useSyncExternalStore(drafting.subscribe, () => drafting.sending(chat));
  const setFiles = (change: (files: File[]) => File[]) => latest.current.onFiles(drafting.set(chat, change));
  useEffect(() => { void drafting.load(chat); }, [chat]);
  // Files are read while another chat may be opened. The message still goes out with the newest state.
  const latest = useRef({ onSend, onFiles });
  useEffect(() => { latest.current = { onSend, onFiles }; });
  // Up/Down recall through this chat's sent messages. histAt counts steps back
  // from the live draft (0 = draft); the draft is saved on the first step up.
  const [histAt, setHistAt] = useState(0);
  const liveDraft = useRef("");
  // A pending photo shown enlarged before sending.
  const [zoom, setZoom] = useState<File | null>(null);
  const [menu, setMenu] = useState<MenuKind>(null);
  useEffect(() => { if (busy || !showAccess) setMenu(m => m === "access" ? null : m); }, [busy, showAccess]);
  // Close the enlarged preview if its photo is removed from the pending files.
  useEffect(() => { if (zoom && !files.includes(zoom)) setZoom(null); }, [files, zoom]);
  const taRef = useRef<HTMLTextAreaElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const rowRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!menu) return;
    const escape = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.isComposing || event.defaultPrevented) return;
      event.preventDefault();
      // The focus goes back to the button that opened the menu, before the menu is gone.
      if (rowRef.current?.contains(document.activeElement)) rowRef.current.querySelector<HTMLElement>("[aria-haspopup][aria-expanded='true']")?.focus();
      setMenu(null);
    };
    window.addEventListener("keydown", escape);
    return () => window.removeEventListener("keydown", escape);
  }, [menu]);

  const toggle = (m: MenuKind) => setMenu(menu === m ? null : m);

  const addFiles = (picked: FileList | readonly File[] | null) => {
    if (!picked?.length) return;
    const added = Array.from(picked);
    setFiles((prev) => {
      const seen = new Set(prev.map((f) => `${f.name}:${f.size}`));
      const fresh = added.filter(f => {
        const id = f.name + ":" + f.size;
        if (seen.has(id)) return false;
        seen.add(id);
        return true;
      });
      return fresh.length ? [...prev, ...fresh] : prev;
    });
  };

  // Files can be dropped anywhere in the window.
  useEffect(() => {
    const over = (e: DragEvent) => {
      if (!e.dataTransfer?.types.includes("Files")) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = "copy";
      setDragging(true);
    };
    const leave = (e: DragEvent) => { if (!e.relatedTarget) setDragging(false); };
    const drop = (e: DragEvent) => {
      setDragging(false);
      if (!e.dataTransfer?.files.length) return;
      e.preventDefault();
      addFiles(e.dataTransfer.files);
      taRef.current?.focus();
    };
    window.addEventListener("dragover", over);
    window.addEventListener("dragleave", leave);
    window.addEventListener("drop", drop);
    return () => {
      window.removeEventListener("dragover", over);
      window.removeEventListener("dragleave", leave);
      window.removeEventListener("drop", drop);
    };
  }, []);

  const removeFile = (index: number) => setFiles((prev) => prev.filter((_, i) => i !== index));

  // The list above the box while a "/command" or "@file" is being typed.
  const [caret, setCaret] = useState(0);
  const [choice, setChoice] = useState(0);
  // Closed with Escape until the text changes. Without the focus it is only out of sight.
  const [dismissed, setDismissed] = useState(false);
  const [left, setLeft] = useState(false);
  const [paths, setPaths] = useState<string[]>();
  const typed = dismissed || left || histAt > 0 ? undefined : completion(draft, caret);
  const picking = typed?.kind === "file" && !!listFiles;
  useEffect(() => {
    if (!picking) return;
    let active = true;
    void listFiles!().then(list => { if (active) setPaths(list); }, () => { if (active) setPaths([]); });
    return () => { active = false; };
  }, [picking, listFiles]);
  const listing = typed?.kind === "command";
  useEffect(() => { if (listing) onCommands(); }, [listing, onCommands]);
  const descriptions: Record<string, string> = {
    ...Object.fromEntries(custom.map(c => [c.name, c.description])),
     plan: t("cmdPlan"), team: t("cmdTeam"), review: t("cmdReview"), init: t("cmdInit"), new: t("cmdNew"), undo: t("cmdUndo") };
  const options: string[] = !typed ? [] : typed.kind === "file" ? picking ? matchFiles(paths ?? [], typed.query) : []
    : [...COMMANDS.filter(name => name === "undo" ? canUndo : name === "new" || name === "plan" || projectOpen), ...custom.map(c => c.name)]
      .filter(name => name.startsWith(typed.query));
  const chosen = Math.min(choice, options.length - 1);
  const choose = (value: string) => {
    if (!typed) return;
    const act = typed.kind === "command" ? appCommand("/" + value) : undefined;
    if (act) { setDraft(""); onCommand(act); return; }
    const next = complete(draft, typed, value);
    setDraft(next.text);
    setCaret(next.caret);
    setChoice(0);
    requestAnimationFrame(() => { taRef.current?.focus(); taRef.current?.setSelectionRange(next.caret, next.caret); });
  };

  // Several waiting messages are not thrown away by one press.
  const [clearing, setClearing] = useState(false);
  const [dragging, setDragging] = useState(false);
  const empty = !draft.trim() && !files.length && !quotes.some(q => q.comment.trim());
  const send = async () => {
    if (drafting.sending(chat)) return;
    const text = draft.trim();
    if (empty) return;
    const act = files.length || quotes.length ? undefined : appCommand(text);
    if (act) {
      if (act === "undo" && !canUndo) return;
      setDraft("");
      onCommand(act);
      return;
    }

    // While this chat works, the message is queued and sent when the reply
    // ends; the model is only checked again at that point.
    if (!working && codex && (!codex.name || codex.signedOut)) { codex.open(); return; }
    if (!working && !codex && !selected?.ready) {
      if ((!hasSource || !models.length) && !codexMenu?.models.length) openProviders();
      else { setQuery(""); setMenu("model"); }
      return;
    }
    const display = text || (files.length ? t("attachedFiles") : "");
    let history = display;
    let images: ImagePart[] = [];
    let attached: AttachedFile[] = [];
    drafting.setSending(chat, true);
    try {
      await onPrepare();
      if (files.length > 0) {
        const label = t("attachedFilesList", { names: files.map(f => f.name).join(", ") });
        images = await attachmentImages(files);
        const texts = await readAttachments(files);
        history = attachmentPrompt(text, label, texts);
        // Pictures are shown as they are, everything else by its name.
        attached = texts.filter((_, i) => !isImageAttachment(files[i]));
      }
    } finally { drafting.setSending(chat, false); }

    if (latest.current.onSend(display, history === display ? undefined : history, images.length ? images : undefined, attached.length ? attached : undefined)) {
      setDraft("");
      setHistAt(0);
      if (quotes.length) onQuotes([]);
      if (files.length) setFiles(() => []);
      taRef.current?.focus();
    }
  };

  return (
    <div className="composer-wrap">
      {zoom && <FileView file={zoom} onClose={() => setZoom(null)} closeLabel={t("close")} />}
      <div className="composer-col">
        {!!queued?.length && <div className="queue-row">
          <div className="queue-head">
            <span>{t("queuedMessages", { count: queued.length })}</span>
            {held && <button type="button" onClick={onReleaseQueue}>{t("sendQueued")}</button>}
            {onClearQueue && (clearing && queued.length > 1
              ? <Confirm label={t("clearQueue")} onCancel={() => setClearing(false)} onConfirm={() => { setClearing(false); onClearQueue(); }} />
              : <button type="button" onClick={() => queued.length > 1 ? setClearing(true) : onClearQueue()}>{t("clearQueue")}</button>)}
          </div>
          {held && <p className="queue-note">{t("queueHeld")}</p>}
          <ul className="queue-list">
            {queued.map(({ text, files, quotes }, index) => <li key={index}>
              <span className="queue-text" title={text}>{text}</span>
              {files > 0 && <span className="queue-extra" title={t("queuedFiles", { count: files })}><Paperclip size={12} />{files}</span>}
              {quotes > 0 && <span className="queue-extra" title={t("queuedQuotes", { count: quotes })}><Quotation size={12} />{quotes}</span>}
              {onRaiseQueued && index > 0 && <button type="button" className="queue-remove" aria-label={t("raiseQueued")} title={t("raiseQueued")}
                onClick={() => onRaiseQueued(index)}><ArrowUp size={14} /></button>}
              {onEditQueued && <button type="button" className="queue-remove" disabled={preparing} aria-label={t("editQueued")} title={t("editQueued")}
                onClick={() => {
                  const back = onEditQueued(index);
                  addFiles([...(back?.images ?? []).map(imageFile), ...(back?.files ?? []).map(asFile)]);
                  taRef.current?.focus();
                }}><Pencil size={13} /></button>}
              {onRemoveQueued && <button type="button" className="queue-remove"
                aria-label={t("removeQueued")} title={t("removeQueued")}
                onClick={() => onRemoveQueued(index)}><X size={14} /></button>}
            </li>)}
          </ul>
        </div>}
        <div className={dragging ? "composer dragging" : "composer"}
        >
          {options.length > 0 && <div className="drop-menu complete-menu" id="complete-menu" role="listbox">
            {options.map((value, i) => <button key={value} id={"complete-" + i} type="button" tabIndex={-1} role="option" aria-selected={i === chosen}
              ref={i === chosen ? el => el?.scrollIntoView({ block: "nearest" }) : undefined}
              onMouseDown={e => e.preventDefault()} onClick={() => choose(value)} title={typed!.kind === "file" ? value : undefined}>
              {typed!.kind === "file" ? <><FileText size={14} /><span>{value}</span></>
                : <><span>/{value}</span><small>{descriptions[value]}</small></>}
            </button>)}
          </div>}
          {dragging && <div className="drop-hint">{t("dropFiles")}</div>}
          {quotes.length > 0 && <QuoteEditor quotes={quotes} onQuotes={onQuotes} focusQuote={focusQuote}
            busy={preparing} send={() => void send()} />}
          {files.some(f => isImageAttachment(f)) && (
            <div className="composer-images">
              {files.map((f, i) => isImageAttachment(f) ? (
                <figure key={`${f.name}-${f.size}-${i}`} className="composer-image" title={f.name}>
                  <AttachmentThumb file={f} onZoom={setZoom} large />
                  <figcaption><span className="attach-name">{f.name}</span></figcaption>
                  <button
                    type="button" className="composer-image-remove"
                    disabled={preparing} onClick={() => removeFile(i)}
                    aria-label={`${t("removeFilePrefix")} ${f.name}`}
                  >
                    <X size={12} />
                  </button>
                </figure>
              ) : null)}
            </div>
          )}
          {files.filter(isImageAttachment).length > MAX_IMAGES && <p className="queue-note" role="status">{t("imagesLimit", { count: MAX_IMAGES })}</p>}
          {files.some(f => !isImageAttachment(f)) && (
            <div className="attach-row">
              {files.map((f, i) => !isImageAttachment(f) && (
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
            onChange={(e) => { setDraft(e.target.value); setHistAt(0); setCaret(e.target.selectionStart); setChoice(0); setDismissed(false); }}
            onSelect={e => setCaret(e.currentTarget.selectionStart)}
            aria-label={t("askSomething")}
            role="combobox" aria-expanded={options.length > 0} aria-controls={options.length ? "complete-menu" : undefined} aria-autocomplete="list"
            aria-activedescendant={options.length ? "complete-" + chosen : undefined}
            onBlur={() => setLeft(true)} onFocus={() => setLeft(false)}
            onPaste={e => {
              if (e.clipboardData.files.length) {
                e.preventDefault();
                addFiles(e.clipboardData.files);
              }
            }}
            placeholder={!draft && suggestion ? suggestion : t("askSomething")}
            rows={1}
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing || preparing) return;
              if (options.length && !e.shiftKey && !e.altKey && !e.ctrlKey && !e.metaKey) {
                const step = e.key === "ArrowDown" ? 1 : e.key === "ArrowUp" ? options.length - 1 : 0;
                if (step) { e.preventDefault(); setChoice((chosen + step) % options.length); return; }
                if (e.key === "Enter" || e.key === "Tab") { e.preventDefault(); choose(options[chosen]); return; }
                if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); setDismissed(true); return; }
              }
              // Up/Down recall through sent messages. Up starts from the draft
              // when the caret is at the very start (so it never hijacks moving
              // the caret within a multi-line draft); Down returns toward it.
              const plain = !e.repeat && !e.altKey && !e.ctrlKey && !e.shiftKey && !e.metaKey;
              const el = e.currentTarget;
              if (e.key === "ArrowUp" && plain && history.length
                  && (histAt > 0 || (el.selectionStart === 0 && el.selectionEnd === 0))) {
                const step = navigateHistory(history, histAt, "up", liveDraft.current);
                if (step) {
                  if (histAt === 0) liveDraft.current = draft;
                  e.preventDefault();
                  setHistAt(step.index);
                  setDraft(step.text);
                  requestAnimationFrame(() => { el.selectionStart = el.selectionEnd = el.value.length; });
                  return;
                }
              }
              if (e.key === "ArrowDown" && plain && histAt > 0
                  && el.selectionStart === el.value.length && el.selectionEnd === el.value.length) {
                const step = navigateHistory(history, histAt, "down", liveDraft.current);
                if (step) {
                  e.preventDefault();
                  setHistAt(step.index);
                  setDraft(step.text);
                  return;
                }
              }
              if (e.key === "Tab" && !draft && suggestion &&
                  !e.shiftKey && !e.altKey && !e.ctrlKey && !e.metaKey) {
                e.preventDefault();
                setDraft(suggestion);
                return;
              }
              // Enter sends now, Ctrl/Cmd+Enter queues behind the running reply
              // (App queues whenever this chat is busy, so both land in the queue).
              if (e.key === "Enter" && !e.shiftKey) {
                e.preventDefault();
                void send();
              }
            }}
          />
          <div className="composer-row" ref={rowRef}>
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
            {codex ? <button type="button" className="connection-chip" onClick={codex.open} title={codex.name ?? t("providers")}>Codex</button> : hasSource && <button type="button" className="connection-chip" onClick={openProviders} title={t("providers")}>
              {provider.local ? provider.profile ? "ACP " + provider.profile : "ACP" : "API"}
            </button>}
            <PickButton model popup="dialog" label={answering && !engineStage ? answering.name : modelName} instead={!!answering && !engineStage}
              note={!answering && !engineStage && (codex || selected?.ready) && limitUntil ? t("limitShort", { time: new Date(limitUntil).toLocaleTimeString(lang, { hour: "2-digit", minute: "2-digit" }) }) : undefined}
              title={answering?.why ?? (limitUntil && (codex || selected) ? t("limitNext", { model: modelName }) : undefined)} open={menu === "model"} onClick={() => {
              setQuery("");
              if (!hasSource && !codexMenu?.models.length) (codex?.open ?? openProviders)();
              else toggle("model");
            }} />
            {variants.length > 1 && <PickButton title={t("variantLabel")} label={variantName(effort)} open={menu === "variant"} onClick={() => toggle("variant")} />}
            {onAway && !busy && <button type="button" className="pick-btn away-toggle" aria-pressed={!!away} title={t("awayHint")} onClick={onAway}>
              <MoonStar size={14} />
              <span>{t("away")}{away ? ", " + t("awayHours", { n: away }) : ""}</span>
            </button>}
            {showAccess && <button type="button" className="pick-btn access-toggle" data-mode={access}
              disabled={busy} aria-haspopup="menu" aria-expanded={menu === "access"} title={modes[access][1]}
              onClick={() => toggle("access")}>
              {access === "autoaccept" ? <ShieldAlert size={14} /> : <ShieldCheck size={14} />}
              <span>{modes[access][0]}</span>
            </button>}
            {showAccess && !busy && menu === "access" && (
              <div className="drop-menu access-menu" role="menu" aria-label={t("taskAccess")} onKeyDown={e => menuKeys(e)}>
                <p>{t("accessNote")}</p>
                {(Object.keys(modes) as PermissionMode[]).map(mode => (
                  <button key={mode} type="button" role="menuitemradio" aria-checked={mode === access} autoFocus={mode === access} onClick={() => {
                    onAccessChange(mode);
                    setMenu(null);
                  }}>
                    <span>{modes[mode][0]}<small>{modes[mode][1]}</small></span>
                    {mode === access && <Check size={14} className="check" />}
                  </button>
                ))}
              </div>
            )}
            {working && onStop ? <>
              <button
                type="button"
                className="send-btn queue-btn"
                onClick={() => void send()}
                aria-label={t("queueMessage")}
                title={t("queueMessage")}
                disabled={preparing || empty}
              >
                <ListPlus size={16} />
              </button>
              <button
                type="button"
                className="send-btn"
                onClick={onStop}
                aria-label={t("stop")}
                title={t("stop")}
              >
                <Square size={13} fill="currentColor" />
              </button>
            </> : <button
              type="button"
              className="send-btn"
              onClick={() => void send()}
              aria-label={t((codex ? codex.name : selected?.ready) ? "send" : hasSource || codex ? "chooseModel" : "missingKey")}
              title={t((codex ? codex.name : selected?.ready) ? "send" : hasSource || codex ? "chooseModel" : "missingKey")}
              disabled={busy || preparing || empty}
            >
              <ArrowUp size={16} strokeWidth={2.4} />
            </button>}

            {menu === "model" && (
              <div className="drop-menu model-menu" role="dialog" aria-label={t("chooseModel")} onKeyDown={e => {
                menuKeys(e, ".model-results button:not(:disabled)");
                if (!e.nativeEvent.isComposing && e.key === "Enter" && e.target instanceof HTMLInputElement) {
                  const first = query.trim() ? matches.find(m => m.ready && m.free !== false) : undefined;
                  if (first) chooseModel(first.value);
                  else if (query.trim() && codexModels[0]) { codexMenu!.choose(codexModels[0].id); setMenu(null); }
                }
              }}>
                <label className="pv-search"><Search size={15} />
                  <input autoFocus value={query} onChange={e => setQuery(e.target.value)} placeholder={t("searchModel")} aria-label={t("searchModel")} />
                </label>
                {paid && hasFree && <div className="source-switch model-filter">
                  <button type="button" aria-pressed={freeOnly} onClick={() => setFreeOnly(true)}>{t("onlyFree")}</button>
                  <button type="button" aria-pressed={!freeOnly} onClick={() => setFreeOnly(false)}>{t("allModels")}</button>
                </div>}
                <div className="model-results">
                  {(known.length ? [known, ...groups] : groups).map((group, n) => <div key={known.length && !n ? "recent" : group[0].value} className="model-group" role="group"
                    aria-label={known.length && !n ? t("recentModels") : undefined}>
                  {!!known.length && !n && <div className="model-recent">{t("recentModels")}</div>}
                  {group.map(m => (
                    <button key={m.value} type="button" disabled={!m.ready} title={[m.id, priceHint(m.price, t)].filter(Boolean).join("\n")} onClick={() => {
                      chooseModel(m.value); taRef.current?.focus();
                    }}>
                      <span>{m.name}</span>
                      <small>{m.price ? priceLabel(m.price, t) : sourceName(m)}{!m.ready && ", " + unavailable(m.pause)}</small>
                      {m.value === current && <Check size={14} />}
                    </button>
                  ))}
                  </div>)}
                  {!!codexModels.length && <div className="model-group" role="group" aria-label="Codex">
                    {codexModels.map(m => <button key={m.id} type="button" title={[m.id, m.about].filter(Boolean).join("\n")} onClick={() => {
                      codexMenu!.choose(m.id); setMenu(null); taRef.current?.focus();
                    }}>
                      <span>{m.name}</span>
                      <small>Codex</small>
                      {codex?.model?.id === m.id && <Check size={14} />}
                    </button>)}
                  </div>}
                  {!matches.length && !codexModels.length && <div className="palette-empty">{t(loading ? "checking" : query ? "noMatches" : "noModels")}</div>}
                </div>
                <button type="button" className="model-manage" onClick={() => { setMenu(null); openProviders(); }}>
                  {t("providers")}
                </button>
              </div>
            )}
            {menu === "variant" && (
              <DropMenu aria-label={t("variantLabel")} onKeyDown={e => menuKeys(e)} ref={el => { el?.querySelector("button")?.focus(); }}
                items={variants.map((v) => ({ label: variantName(v), value: v, active: v === effort }))}
                onPick={(value) => { if (codex) codex.onEffort(value); else onVariantChange(value); setMenu(null); }}
              />
            )}
          </div>
        </div>
      </div>
      {menu && <div className="drop-backdrop" onClick={() => setMenu(null)} />}
    </div>
  );
}
