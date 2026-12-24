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
  id: string;
  name: string;
  dot: string;
  icon: ProjectIcon;
  sessions: SessionItem[];
}

export type Seg = { t: string; b?: boolean };

export type Block =
  | { type: "user"; text: string; quotes?: import("./app/quotes").Quote[]; images?: string[] }
  | { type: "assistant"; text: string; changes?: import("./app/diff").FileChange[];
      // Key of the saved file copies, and whether these edits are undone right now.
      undo?: string; undone?: boolean;
      // Key of the saved journal, and whether files changed while the notes of the project did not.
      journal?: string; stale?: boolean }
  | { type: "tools"; segs: Seg[] }
  | { type: "changed"; count: number }
  | { type: "note"; text: string };
