import { useRef, useState } from "react";
import { ArrowUp, FileText, Plus, X } from "lucide-react";
import { agents, models, variants } from "../../data/mock";
import { DropMenu, PickButton } from "../ui/controls";
import { useLang } from "../../app/i18n";

type MenuKind = "agent" | "model" | "variant" | null;

interface ComposerProps {
  agent: string;
  modelId: string;
  variant: string;
  onAgentChange: (v: string) => void;
  onModelChange: (id: string) => void;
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
  agent,
  modelId,
  variant,
  onAgentChange,
  onModelChange,
  onVariantChange,
  onSend,
}: ComposerProps) {
  const { t } = useLang();
  const modelName = models.find((m) => m.id === modelId)?.name ?? modelId;
  const [draft, setDraft] = useState("");
  const [files, setFiles] = useState<File[]>([]);
  const [menu, setMenu] = useState<MenuKind>(null);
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
    const text = draft.trim();
    if (!text && files.length === 0) return;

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
            <PickButton label={agent} open={menu === "agent"} onClick={() => toggle("agent")} />
            <PickButton label={modelName} open={menu === "model"} onClick={() => toggle("model")} />
            <PickButton label={variant} open={menu === "variant"} onClick={() => toggle("variant")} />
            <button
              type="button"
              className="send-btn"
              onClick={() => void send()}
              aria-label={t("send")}
              disabled={!draft.trim() && files.length === 0}
            >
              <ArrowUp size={16} strokeWidth={2.4} />
            </button>

            {menu === "agent" && (
              <DropMenu
                items={agents.map((a) => ({ label: a, active: a === agent }))}
                onPick={(label) => { onAgentChange(label); setMenu(null); }}
              />
            )}
            {menu === "model" && (
              <DropMenu
                items={models.map((m) => ({ label: m.name, value: m.id, active: m.id === modelId }))}
                onPick={(id) => { onModelChange(id); setMenu(null); }}
              />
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
