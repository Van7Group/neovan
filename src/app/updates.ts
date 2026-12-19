// Update check against public GitHub Releases of Van7Group/neovan.
// Web build cannot self-install: it only informs the user and links to the
// release page. The signed desktop updater comes with desktop packaging.

export const APP_VERSION = "0.1.0";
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
