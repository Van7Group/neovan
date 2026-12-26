// A preference that cannot be written stays for this start only. A full storage must not break the window.
export function remember(key: string, value: string): boolean {
  try { localStorage.setItem(key, value); return true; } catch { return false; }
}

// After a damaged list of chats their files, drafts and undo copies are nobody's. They are kept for a
// while, because the chats may still be brought back from the saved copy.
const HOLD_KEY = "neovan-keep-copies", HOLD = 14 * 24 * 60 * 60_000;
export const holdCopies = (now = Date.now()) => remember(HOLD_KEY, String(now + HOLD));
export function copiesHeld(now = Date.now()): boolean {
  const until = Number(localStorage.getItem(HOLD_KEY));
  if (until > now) return true;
  if (until) localStorage.removeItem(HOLD_KEY);
  return false;
}
