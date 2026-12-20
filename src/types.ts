export interface SessionItem {
  id: string;
  title: string;
  letter: string;
}

export type ProjectIcon = "code" | "globe" | "terminal" | "folder" | "book" | "chart";

export interface ProjectItem {
  root?: string;
  id: string;
  name: string;
  dot: string;
  icon: ProjectIcon;
  sessions: SessionItem[];
}

export type Seg = { t: string; b?: boolean };

export type Block =
  | { type: "user"; text: string }
  | { type: "assistant"; text: string }
  | { type: "tools"; segs: Seg[] }
  | { type: "changed"; count: number }
  | { type: "note"; text: string };
