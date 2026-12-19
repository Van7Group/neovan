export interface SessionItem {
  id: string;
  title: string;
  letter: string;
}

export interface ProjectItem {
  id: string;
  name: string;
  dot: string;
  sessions: SessionItem[];
}

export type Seg = { t: string; b?: boolean };

export type Block =
  | { type: "user"; text: string }
  | { type: "assistant"; text: string }
  | { type: "tools"; segs: Seg[] }
  | { type: "changed"; count: number }
  | { type: "note"; text: string };
