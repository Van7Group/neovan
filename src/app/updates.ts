import type { Update } from "@tauri-apps/plugin-updater";
import app from "../../package.json" with { type: "json" };

export const APP_VERSION = app.version;
const REPO = "Van7Group/neovan";
export const RELEASE_URL = `https://github.com/${REPO}/releases/latest`;
const CHECK_INTERVAL = 15 * 60_000;
const RETRY_INTERVAL = 90_000;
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
  phase: "available" | "checking" | "downloading" | "preparing" | "ready" | "installing" | "failed" | "restart";
  percent?: number;
  bytes?: number;
  total?: number;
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

type Trigger = "periodic" | "manual" | "install";

/** One schedule for the automatic checks, Settings and the install button. */
export function watchUpdates(notify: (notice: UpdateNotice | null) => void, working: () => boolean) {
  const lifetime = new AbortController();
  const { signal } = lifetime;
  let due = Date.now() + 1_500;
  let pending: Promise<UpdateCheck> | null = null;
  let installRequested = false;
  let retries = 0;
  let dismissed = "";
  let offered = "";
  // The native handle owns the verified download. Closing it discards the bytes.
  let staged: Update | null = null;
  function discard() {
    void staged?.close().catch(() => {});
    staged = null;
  }
  // A package the installer turned down once. It gets a second try, then it is downloaded again.
  let broken: Update | null = null;
  // This version is in place already, only the running app is still the old one.
  let installed = "";
  let shown: UpdateNotice | null = null;
  let activity = 0;
  const markActivity = () => { activity++; };
  const show = (notice: UpdateNotice | null) => {
    if (signal.aborted) return;
    shown = notice;
    notify(notice);
  };

  // The window keeps its place and comes back visible. Without an answer the update goes on as it is.
  async function shell(command: "before_restart" | "after_failed_install") {
    try {
      const { invoke } = await import("@tauri-apps/api/core");
      await (command === "before_restart" ? invoke("before_restart") : invoke("after_failed_install"));
    } catch { /* nothing to lose */ }
  }

  async function restart(version: string) {
    try {
      const { relaunch } = await import("@tauri-apps/plugin-process");
      await shell("before_restart");
      await relaunch();
    } catch {
      show({ version, phase: "restart" });
    }
  }

  async function check(trigger: Trigger): Promise<UpdateCheck> {
    let native: Update | null = null;
    const started = activity;
    const requested = trigger === "install" ? offered : "";
    const canInstall = () => !signal.aborted && !working() && activity === started;
    if (requested && !staged) show({ version: requested, phase: "checking" });
    try {
      let result: UpdateCheck;
      if (requested && staged?.version === requested) {
        native = staged;
        result = { status: "available", version: requested, url: RELEASE_URL };
      } else if (isTauri()) {
        const updater = await import("@tauri-apps/plugin-updater");
        native = await updater.check({ timeout: CHECK_TIMEOUT });
        result = native
          ? { status: "available", version: native.version, url: RELEASE_URL }
          : { status: "latest", version: APP_VERSION };
      } else {
        result = await browserCheck(signal);
      }
      if (signal.aborted) return result;
      if (result.status !== "available" || result.version !== staged?.version) discard();
      if (trigger === "manual") dismissed = "";
      if (result.status !== "available" || result.version === dismissed) {
        offered = "";
        show(null);
        return result;
      }

      const { version } = result;
      offered = version;
      if (version === installed) {
        show({ version, phase: "restart" });
        return result;
      }
      // An error stays until the user acts, a background check must not turn it into an offer.
      if (trigger === "periodic" && shown?.phase === "failed" && shown.version === version) return result;
      if (!native || requested !== version || !canInstall()) {
        show({ version, phase: staged ? "ready" : "available" });
        return result;
      }

      // The user can start typing while the package downloads. In that case
      // leave the app running and ask before starting the Windows installer.
      if (native !== staged) {
        show({ version, phase: "downloading" });
        let total = 0;
        let bytes = 0;
        let last = -1;
        await native.download((event) => {
          if (event.event === "Started") total = event.data.contentLength ?? 0;
          if (event.event === "Finished") show({ version, phase: "preparing" });
          if (event.event !== "Progress") return;
          bytes += event.data.chunkLength;
          const percent = total ? Math.min(100, Math.floor(bytes * 100 / total)) : undefined;
          const step = percent ?? Math.floor(bytes / 1_000_000);
          if (last === step) return;
          last = step;
          show({ version, phase: "downloading", percent, bytes, total });
        }, { timeout: 5 * 60_000 });
      }
      if (signal.aborted) return result;
      if (!canInstall()) {
        staged = native;
        show({ version, phase: "ready" });
        return result;
      }
      staged = null;
      show({ version, phase: "installing" });
      try {
        await shell("before_restart");
        await native.install();
      } catch (error) {
        await shell("after_failed_install");
        if (native !== broken && !signal.aborted) staged = broken = native;
        throw error;
      }
      installed = version;
      await restart(version);
      return result;
    } catch (error) {
      if (requested) show({ version: offered, phase: "failed" });
      return { status: "error", message: error instanceof Error ? error.message : String(error) };
    } finally {
      if (native !== staged) await native?.close().catch(() => {});
    }
  }

  function run(trigger: Trigger) {
    if (pending) return pending;
    due = Date.now() + CHECK_INTERVAL;
    window.clearTimeout(timer);
    pending = check(trigger).then(result => {
      // A release can be out before its files are. Look again soon, a few times.
      if (result.status !== "error" || trigger === "install") retries = 0;
      else if (navigator.onLine && retries < 3) { retries++; due = Date.now() + RETRY_INTERVAL; }
      else retries = 0;
      return result;
    }).finally(() => {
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
      void run("periodic");
    }
  }

  let timer = window.setTimeout(whenDue, 1_500);
  for (const event of ["pointerdown", "keydown", "click", "input", "drop", "paste"]) {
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
      if (requested === installed) {
        await restart(requested);
        installRequested = false;
        return;
      }
      // An automatic check may already be running when the user clicks.
      if (pending) await pending;
      if (!signal.aborted && !working() && clicked === activity && requested === offered && requested !== dismissed) {
        await run("install");
      }
      installRequested = false;
    },
    dismiss() {
      discard();
      // Closing an error only puts the message away. The version is offered again later.
      dismissed = shown?.phase === "failed" ? "" : offered;
      show(null);
    },
    stop() {
      discard();
      lifetime.abort();
      window.clearTimeout(timer);
    },
  };
}
