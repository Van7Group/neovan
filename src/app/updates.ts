import type { Update } from "@tauri-apps/plugin-updater";

export const APP_VERSION = "0.3.6";
const REPO = "Van7Group/neovan";
export const RELEASE_URL = `https://github.com/${REPO}/releases/latest`;
const CHECK_INTERVAL = 15 * 60_000;
const CHECK_TIMEOUT = 20_000;

export type UpdateCheck =
  | { status: "latest"; version: string }
  | { status: "available"; version: string; url: string }
  | { status: "none" } // no releases published yet
  | { status: "error"; message: string };

function parse(version: string): number[] {
  return version
    .replace(/^v/, "")
    .split(".")
    .map((p) => Number.parseInt(p, 10) || 0);
}

/** Returns >0 if a is newer than b, <0 if older, 0 if equal. */
export function compareVersions(a: string, b: string): number {
  const pa = parse(a);
  const pb = parse(b);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (d !== 0) return d;
  }
  return 0;
}

export function isTauri(): boolean {
  return typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
}

export interface UpdateNotice {
  version: string;
  phase: "available" | "checking" | "downloading" | "installing" | "failed" | "restart";
  percent?: number;
}

async function browserCheck(signal: AbortSignal): Promise<UpdateCheck> {
  const res = await fetch(`https://api.github.com/repos/${REPO}/releases/latest`, {
    headers: { Accept: "application/vnd.github+json" },
    signal: AbortSignal.any([signal, AbortSignal.timeout(CHECK_TIMEOUT)]),
  });
  if (res.status === 404) return { status: "none" };
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const data = (await res.json()) as { tag_name?: string };
  const version = data.tag_name?.replace(/^v/, "");
  if (!version) return { status: "none" };
  return compareVersions(version, APP_VERSION) > 0
    ? { status: "available", version, url: RELEASE_URL }
    : { status: "latest", version };
}

type Trigger = "startup" | "periodic" | "manual" | "install";

/** One schedule for the automatic checks, Settings and the install button. */
export function watchUpdates(notify: (notice: UpdateNotice | null) => void, working: () => boolean) {
  const lifetime = new AbortController();
  const { signal } = lifetime;
  const startup = Date.now() + 1_500;
  let due = startup;
  let pending: Promise<UpdateCheck> | null = null;
  let installRequested = false;
  let dismissed = "";
  let offered = "";
  let activity = 0;
  const markActivity = () => { activity++; };
  const show = (notice: UpdateNotice | null) => {
    if (!signal.aborted) notify(notice);
  };

  async function check(trigger: Trigger): Promise<UpdateCheck> {
    let native: Update | null = null;
    const started = activity;
    const requested = trigger === "install" ? offered : "";
    const unattended = trigger === "startup" && !started && !working();
    const canInstall = () => !signal.aborted && !working() && activity === started;
    if (requested) show({ version: requested, phase: "checking" });
    try {
      let result: UpdateCheck;
      if (isTauri()) {
        const updater = await import("@tauri-apps/plugin-updater");
        native = await updater.check({ timeout: CHECK_TIMEOUT });
        result = native
          ? { status: "available", version: native.version, url: RELEASE_URL }
          : { status: "latest", version: APP_VERSION };
      } else {
        result = await browserCheck(signal);
      }
      if (signal.aborted) return result;
      if (trigger === "manual") dismissed = "";
      if (result.status !== "available" || result.version === dismissed) {
        offered = "";
        show(null);
        return result;
      }

      const { version } = result;
      offered = version;
      if (!native || (!unattended && requested !== version) || !canInstall()) {
        show({ version, phase: "available" });
        return result;
      }

      // The user can start typing while the package downloads. In that case
      // leave the app running and ask before starting the Windows installer.
      show({ version, phase: "downloading" });
      let total = 0;
      let bytes = 0;
      let percent = 0;
      await native.download((event) => {
        if (event.event === "Started") total = event.data.contentLength ?? 0;
        if (event.event !== "Progress" || !total) return;
        bytes += event.data.chunkLength;
        const next = Math.min(100, Math.round(bytes * 100 / total));
        if (next === percent) return;
        percent = next;
        show({ version, phase: "downloading", percent });
      }, { timeout: 5 * 60_000 });
      if (!canInstall()) {
        show({ version, phase: "available" });
        return result;
      }
      show({ version, phase: "installing" });
      await native.install();
      try {
        const { relaunch } = await import("@tauri-apps/plugin-process");
        await relaunch();
      } catch {
        show({ version, phase: "restart" });
      }
      return result;
    } catch (error) {
      if (requested || (native && unattended)) show({ version: offered, phase: "failed" });
      return { status: "error", message: error instanceof Error ? error.message : String(error) };
    } finally {
      await native?.close().catch(() => {});
    }
  }

  function run(trigger: Trigger) {
    if (pending) return pending;
    due = Date.now() + CHECK_INTERVAL;
    window.clearTimeout(timer);
    pending = check(trigger).finally(() => {
      pending = null;
      if (!signal.aborted) timer = window.setTimeout(whenDue, Math.max(0, due - Date.now()));
    });
    return pending;
  }

  function whenDue() {
    if (signal.aborted || pending) return;
    const now = Date.now();
    if (now < due) {
      // Timers can wake slightly early. Also keep a timer after a clock change.
      window.clearTimeout(timer);
      timer = window.setTimeout(whenDue, Math.min(CHECK_INTERVAL, due - now));
    } else if (navigator.onLine) {
      void run(due === startup && now - startup < CHECK_TIMEOUT ? "startup" : "periodic");
    }
  }

  let timer = window.setTimeout(whenDue, 1_500);
  for (const event of ["pointerdown", "keydown", "click", "input", "drop", "paste", "wheel"]) {
    window.addEventListener(event, markActivity, { capture: true, passive: true, signal });
  }
  window.addEventListener("focus", whenDue, { signal });
  window.addEventListener("online", whenDue, { signal });
  document.addEventListener("visibilitychange", whenDue, { signal });
  return {
    markActivity,
    checkForUpdates: () => run("manual"),
    async install() {
      if (!offered || working() || installRequested) return;
      installRequested = true;
      const requested = offered;
      const clicked = activity;
      // An automatic check may already be running when the user clicks.
      if (pending) await pending;
      if (!signal.aborted && !working() && clicked === activity && requested === offered && requested !== dismissed) {
        await run("install");
      }
      installRequested = false;
    },
    dismiss() {
      dismissed = offered;
      show(null);
    },
    stop() {
      lifetime.abort();
      window.clearTimeout(timer);
    },
  };
}
