import type { ComponentProps } from "react";
import { useLang } from "../../app/i18n";
import { useFocusBack } from "./focusBack";

// A block that takes the focus and gives it back when it leaves.
export function FocusHome(props: ComponentProps<"div">) {
  const back = useFocusBack();
  return <div {...props} ref={back} />;
}
export function FocusForm(props: ComponentProps<"form">) {
  const back = useFocusBack();
  return <form {...props} ref={back} />;
}

// Asked before something is deleted. "Cancel" stands last, where the bin was, so a double click deletes nothing.
export function Confirm({ label, disabled, onConfirm, onCancel }: { label: string; disabled?: boolean; onConfirm: () => void; onCancel: () => void }) {
  const { t } = useLang();
  return <FocusHome className="confirm-row" role="group" aria-label={label} onKeyDown={e => {
    if (e.key !== "Escape" || e.nativeEvent.isComposing) return;
    e.preventDefault();
    e.stopPropagation();
    onCancel();
  }}>
    <button type="button" className="set-btn danger" disabled={disabled} onClick={onConfirm}>{label}</button>
    <button type="button" className="set-btn" autoFocus onClick={onCancel}>{t("cancel")}</button>
  </FocusHome>;
}
