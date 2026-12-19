// Update handling.
//
// Desktop (Tauri): talks to the signed updater feed on GitHub Releases
// (latest.json). On startup it checks automatically; when a newer signed
// build exists it downloads, installs and relaunches — no manual steps.
// Browser/dev mode: falls back to a plain GitHub API check and only links
// to the release page (a web page cannot replace itself).

export const APP_VERSION = "0.3.3";
const REPO = "Van7Group/neovan";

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

export async function checkForUpdates(): Promise<UpdateCheck> {
  try {
    const res = await fetch(`https://api.github.com/repos/${REPO}/releases/latest`, {
      headers: { Accept: "application/vnd.github+json" },
    });
    if (res.status === 404) return { status: "none" };
    if (!res.ok) return { status: "error", message: `HTTP ${res.status}` };
    const data = (await res.json()) as { tag_name?: string; html_url?: string };
    const tag = data.tag_name ?? "";
    if (!tag) return { status: "none" };
    if (compareVersions(tag, APP_VERSION) > 0) {
      return { status: "available", version: tag.replace(/^v/, ""), url: data.html_url ?? `https://github.com/${REPO}/releases` };
    }
    return { status: "latest", version: tag.replace(/^v/, "") };
  } catch (err) {
    return { status: "error", message: err instanceof Error ? err.message : String(err) };
  }
}

type ProgressEvent = {
  event: string;
  data?: { contentLength?: number; chunkLength?: number };
};

import type { Lang } from "./i18n";

const UPDATE_STRINGS: Record<Lang, { found: string; downloading: string; downloadingPct: string; installed: string }> = {
  en: {
    found: "Found version {version} — downloading…",
    downloading: "Downloading version {version}…",
    downloadingPct: "Downloading version {version}… {pct}%",
    installed: "Installation complete — restarting…",
  },
  ru: {
    found: "Найдена версия {version} — загружаем…",
    downloading: "Загружаем версию {version}…",
    downloadingPct: "Загружаем версию {version}… {pct}%",
    installed: "Установка завершена — перезапускаем…",
  },
};

/**
 * Desktop path: check the signed feed; if a newer build exists, download,
 * install and relaunch automatically. Returns true when an update was
 * found and handled (the app is about to restart).
 */
export async function autoUpdateDesktop(
  onProgress: (text: string) => void,
  lang: Lang = "en",
): Promise<boolean> {
  const s = UPDATE_STRINGS[lang];
  const fill = (tpl: string, vars: Record<string, string | number>) =>
    Object.entries(vars).reduce((acc, [k, v]) => acc.replaceAll(`{${k}}`, String(v)), tpl);
  try {
    const { check } = await import("@tauri-apps/plugin-updater");
    const update = await check();
    if (!update) return false;

    onProgress(fill(s.found, { version: update.version }));
    let total = 0;
    let downloaded = 0;
    await update.downloadAndInstall((event: ProgressEvent) => {
      if (event.event === "Started") {
        total = event.data?.contentLength ?? 0;
      } else if (event.event === "Progress") {
        downloaded += event.data?.chunkLength ?? 0;
        const pct = total > 0 ? Math.round((downloaded / total) * 100) : null;
        onProgress(
          pct !== null
            ? fill(s.downloadingPct, { version: update.version, pct })
            : fill(s.downloading, { version: update.version }),
        );
      } else if (event.event === "Finished") {
        onProgress(s.installed);
      }
    });
    const { relaunch } = await import("@tauri-apps/plugin-process");
    await relaunch();
    return true;
  } catch {
    return false;
  }
}
