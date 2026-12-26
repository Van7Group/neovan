export interface SessionItem {
  id: string;
  title: string;
  letter: string;
  archived?: boolean;
  permission?: { scope: string; mode: "edits" | "autoaccept" };
}

export type ProjectIcon =
  | "code" | "globe" | "terminal" | "folder" | "book" | "chart"
  | "rocket" | "star" | "zap" | "cpu" | "database" | "server" | "cloud"
  | "git-branch" | "bug" | "wrench" | "palette" | "camera" | "music"
  | "briefcase" | "graduation-cap" | "lightbulb" | "target" | "gem"
  | "layers" | "compass" | "leaf" | "hammer" | "flask" | "heart";

export interface ProjectItem {
  pinned?: boolean;
  root?: string;
  // Run by the app after the agent changed files here.
  check?: import("./app/check").Check;
  id: string;
  name: string;
  dot: string;
  icon: ProjectIcon;
  sessions: SessionItem[];
}

export type Seg = { t: string; b?: boolean };

export type Block =
  | { type: "user"; text: string; quotes?: import("./app/quotes").Quote[]; images?: string[]; files?: string[]; attached?: string }
  | { type: "assistant"; text: string; changes?: import("./app/diff").FileChange[];
      // Key of the saved file copies, and whether these edits are undone right now.
      undo?: string; undone?: boolean;
      // Key of the saved journal, and whether files changed while the notes of the project did not.
      journal?: string; stale?: boolean;
      // The project's check after these edits, and the name of the model when it reviewed the work of another.
      check?: import("./app/check").CheckResult; review?: string;
      // The reply ended with an error, or the app closed before its first word.
      failed?: boolean; cut?: boolean;
      // Why another model answers instead of the chosen one, and its name.
      swap?: string; by?: string;
      // The reply is still being written on a server, see app/away.ts.
      away?: import("./app/away").Away;
      // Keys of the pictures of pages the agent opened.
      shots?: string[] }
  | { type: "tools"; segs: Seg[] }
  | { type: "changed"; count: number }
  | { type: "note"; text: string };
