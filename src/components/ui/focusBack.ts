import { useState, type RefCallback } from "react";

/**
 * A ref for a form or a window that takes the focus. When it leaves the page with the focus inside,
 * the focus goes to the element it came from, or to the button now standing in its place.
 */
export function focusBack(from?: Element | null): RefCallback<HTMLElement> {
  const opener = from && from !== document.body ? from as HTMLElement : undefined;
  let last: HTMLElement | undefined;
  return el => {
    if (!el) return;
    // StrictMode detaches and attaches a ref at once: the focus stays where it was.
    if (last && el.contains(last)) last.focus();
    last = undefined;
    return () => {
      const active = document.activeElement;
      if (!(active instanceof HTMLElement) || !el.contains(active)) return;
      if (opener?.isConnected) {
        last = active;
        opener.focus();
        return;
      }
      const parent = el.parentElement;
      const at = parent ? [...parent.children].indexOf(el) : -1;
      queueMicrotask(() => {
        // Something else may have taken the focus already.
        if (el.isConnected || document.activeElement !== document.body) return;
        // The button itself comes back after a question that stood in its place.
        const label = opener?.getAttribute("aria-label");
        const same = label && [...parent?.querySelectorAll("button") ?? []].find(b => b.getAttribute("aria-label") === label);
        if (same) return same.focus();
        const next = parent?.children[at];
        const button = next instanceof HTMLButtonElement ? next
          : [...next?.querySelectorAll("button") ?? []].find(b => b.textContent === opener?.textContent);
        button?.focus();
      });
    };
  };
}

// Remembers what had the focus just before the component appeared.
export function useFocusBack() {
  return useState(() => focusBack(typeof document === "undefined" ? undefined : document.activeElement))[0];
}
