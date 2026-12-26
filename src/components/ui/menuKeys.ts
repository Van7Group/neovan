import type { KeyboardEvent } from "react";

// Where the focus goes in a list of `count` items. -1 is a field above the list.
export function nextItem(key: string, at: number, count: number, field = false): number | undefined {
  if (!count) return;
  if (key === "ArrowDown") return (at + 1) % count;
  if (key === "ArrowUp") return at <= 0 ? count - 1 : at - 1;
  // In a field these two move the caret.
  if (field) return;
  if (key === "Home") return 0;
  if (key === "End") return count - 1;
}

// The same for a grid whose rows wrap: up and down go to the nearest item of the next row.
export function nextInGrid(key: string, at: number, items: { left: number; top: number }[]): number | undefined {
  if (key === "ArrowRight") return nextItem("ArrowDown", at, items.length);
  if (key === "ArrowLeft") return nextItem("ArrowUp", at, items.length);
  if (key !== "ArrowDown" && key !== "ArrowUp") return nextItem(key, at, items.length);
  const from = items[at];
  if (!from) return;
  const away = (item: { top: number }) => key === "ArrowDown" ? item.top - from.top : from.top - item.top;
  const row = Math.min(...items.map(away).filter(d => d > 0));
  let best: number | undefined;
  items.forEach((item, i) => {
    if (away(item) === row && (best === undefined || Math.abs(item.left - from.left) < Math.abs(items[best].left - from.left))) best = i;
  });
  return best;
}

export function gridKeys(event: KeyboardEvent<HTMLElement>) {
  if (event.nativeEvent.isComposing || event.altKey || event.ctrlKey || event.metaKey) return;
  const all = [...event.currentTarget.querySelectorAll<HTMLElement>("button")];
  const next = nextInGrid(event.key, all.indexOf(document.activeElement as HTMLElement), all.map(el => el.getBoundingClientRect()));
  if (next === undefined) return;
  event.preventDefault();
  all[next].focus();
}

// Arrows, Home and End move through the buttons of a menu.
export function menuKeys(event: KeyboardEvent<HTMLElement>, buttons = "button:not(:disabled)") {
  if (event.nativeEvent.isComposing || event.altKey || event.ctrlKey || event.metaKey) return;
  const all = [...event.currentTarget.querySelectorAll<HTMLElement>(buttons)];
  const next = nextItem(event.key, all.indexOf(document.activeElement as HTMLElement), all.length, event.target instanceof HTMLInputElement);
  if (next === undefined) return;
  event.preventDefault();
  all[next].focus();
}
