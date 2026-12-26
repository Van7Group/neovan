import { useEffect, useRef } from "react";
import { X } from "lucide-react";

export function Lightbox({ src, alt, onClose, closeLabel }: { src: string; alt: string; onClose: () => void; closeLabel: string }) {
  const close = useRef<HTMLButtonElement>(null);
  // The focus goes to the only button and comes back where it was.
  useEffect(() => {
    const back = document.activeElement;
    close.current?.focus();
    return () => { if (back instanceof HTMLElement && back.isConnected) back.focus(); };
  }, []);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") { e.stopPropagation(); onClose(); } if (e.key === "Tab") { e.preventDefault(); close.current?.focus(); } };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [onClose]);
  return <div className="lightbox" role="dialog" aria-modal="true" aria-label={alt} onClick={onClose}>
    <button ref={close} type="button" className="lightbox-close" aria-label={closeLabel} onClick={onClose}><X size={20} /></button>
    {src && <img src={src} alt={alt} onClick={e => e.stopPropagation()} />}
  </div>;
}
