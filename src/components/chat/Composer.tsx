import { useRef, useState } from "react";
import { ArrowUp, Plus } from "lucide-react";
import { agents, models, variants } from "../../data/mock";
import { DropMenu, PickButton } from "../ui/controls";

type MenuKind = "agent" | "model" | "variant" | null;

interface ComposerProps {
  agent: string;
  modelId: string;
  variant: string;
  onAgentChange: (v: string) => void;
  onModelChange: (id: string) => void;
  onVariantChange: (v: string) => void;
  onSend: (text: string) => boolean;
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
  const modelName = models.find((m) => m.id === modelId)?.name ?? modelId;
  const [draft, setDraft] = useState("");
  const [menu, setMenu] = useState<MenuKind>(null);
  const taRef = useRef<HTMLTextAreaElement>(null);

  const toggle = (m: MenuKind) => setMenu(menu === m ? null : m);

  const send = () => {
    const text = draft.trim();
    if (!text) return;
    if (onSend(text)) {
      setDraft("");
      taRef.current?.focus();
    }
  };

  return (
    <div className="composer-wrap">
      <div className="composer-col">
        <div className="composer">
          <textarea
            ref={taRef}
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            placeholder="Спросите что-нибудь…"
            rows={2}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.shiftKey) {
                e.preventDefault();
                send();
              }
            }}
          />
          <div className="composer-row">
            <button type="button" className="plus-btn" aria-label="Прикрепить">
              <Plus size={17} />
            </button>
            <PickButton label={agent} open={menu === "agent"} onClick={() => toggle("agent")} />
            <PickButton label={modelName} open={menu === "model"} onClick={() => toggle("model")} />
            <PickButton label={variant} open={menu === "variant"} onClick={() => toggle("variant")} />
            <button type="button" className="send-btn" onClick={send} aria-label="Отправить">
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
