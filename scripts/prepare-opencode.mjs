// Official Windows release. The two SHA-256 pins cover both the release asset
// (GitHub releases API digest) and its sole member, including cached binaries.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { copyFile, mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const version = "2.6.6";
const archiveHash = "27c459b7507a9d1c9177130113ddfc030dd2002a6377492a619eb0d8719bed02";
const exeHash = "0288c42bedd7c7694e382157f9cbb1b1ea98881b90247ba6c993eed02539cb9b";
const release = `https://github.com/anomalyco/opencode/releases/download/v${version}/opencode-windows-x64.zip`;
const folder = fileURLToPath(new URL("../src-tauri/engine/", import.meta.url));
const binary = join(folder, "opencode.exe");

async function digest(path) {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  return hash.digest("hex");
}

async function prepare() {
  const target = process.env.TAURI_ENV_TARGET_TRIPLE ?? "";
  if (process.platform !== "win32" || (target ? !target.startsWith("x86_64-pc-windows-") : process.arch !== "x64")) {
    throw Error("The NeoVan OpenCode bundle requires a Windows x64 target.");
  }
  const entries = await readdir(folder, { withFileTypes: true });
  if (!entries.some(e => e.name === "LICENSE.txt") ||
      entries.some(e => !e.isFile() || !["LICENSE.txt", "opencode.exe"].includes(e.name))) {
    throw Error("Unexpected contents or missing license in src-tauri/engine.");
  }
  if (entries.some(e => e.name === "opencode.exe") && await digest(binary) === exeHash) return;

  if (!process.env.SystemRoot) throw Error("SystemRoot is not set, so curl.exe and tar.exe of Windows cannot be found.");
  const system = join(process.env.SystemRoot, "System32");
  const work = await mkdtemp(join(tmpdir(), "neovan-build-"));
  const zip = join(work, "release.zip");
  const unpacked = join(work, "opencode.exe");
  try {
    execFileSync(join(system, "curl.exe"), [
      "--disable", "--fail", "--silent", "--show-error", "--location", "--proto", "=https",
      "--max-time", "300", "--retry", "2", "--output", zip, release,
    ], { windowsHide: true });
    if (await digest(zip) !== archiveHash) throw Error("OpenCode release integrity check failed.");
    execFileSync(join(system, "tar.exe"), ["-xf", zip, "-C", work, "opencode.exe"], { windowsHide: true });
    if (await digest(unpacked) !== exeHash) throw Error("OpenCode CLI integrity check failed.");
    await copyFile(unpacked, binary);
  } finally {
    await rm(work, { recursive: true, force: true });
  }
}

await prepare();
console.log(`Verified OpenCode ${version} for Windows x64`);
