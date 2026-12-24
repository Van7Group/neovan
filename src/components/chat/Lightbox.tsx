import { useEffect } from "react";
import { X } from "lucide-react";

export function Lightbox({ src, onClose, closeLabel }: { src: string; onClose: () => void; closeLabel: string }) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") { e.stopPropagation(); onClose(); } };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [onClose]);
  return <div className="lightbox" role="dialog" aria-modal="true" onClick={onClose}>
    <button type="button" className="lightbox-close" aria-label={closeLabel} onClick={onClose}><X size={20} /></button>
    {src && <img src={src} alt="" onClick={e => e.stopPropagation()} />}
  </div>;
}
