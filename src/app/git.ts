import type { FileChange } from "./diff.ts";

export type GitState = "new" | "changed" | "deleted" | "conflict";
export interface GitFile { path: string; state: GitState; secret: boolean }
// "more" counts files that are not listed.
export interface GitChanges { branch: string; files: GitFile[]; more: number }

// Null when the project is not under git.
export function readGit(text: string | null): GitChanges | null {
  if (text === null) return null;
  const all = JSON.parse(text) as GitChanges;
  if (!Array.isArray(all.files)) throw Error("Invalid list of changes");
  return all;
}

// Files with keys and passwords go into a commit only when the user picks them.
export const picked = (file: GitFile, picks: Record<string, boolean>) =>
  file.state !== "conflict" && (picks[file.path] ?? !file.secret);

export const chosen = (files: GitFile[], picks: Record<string, boolean>) =>
  files.filter(f => picked(f, picks)).map(f => f.path);

export const lineNote = (change: FileChange & { at: number[] }, index: number) =>
  ({ source: change.path + ":" + change.at[index], text: change.lines[index] });
