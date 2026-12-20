import { Menu, PanelLeft } from "lucide-react";
import { useLang } from "../../app/i18n";

export default function Titlebar({
  onMenu,
  sideOpen,
  onToggleSide,
}: {
  onMenu: () => void;
  sideOpen: boolean;
  onToggleSide: () => void;
}) {
  const { t } = useLang();
  return (
    <div className="titlebar-strip">
      <button type="button" className="tb-icon" onClick={onMenu} aria-label={t("palette")}>
        <Menu size={16} />
      </button>
      <button
        type="button"
        className={`tb-icon${sideOpen ? " active" : ""}`}
        onClick={onToggleSide}
        aria-label={t("sidebar")}
      >
        <PanelLeft size={15} />
      </button>
    </div>
  );
}
