import type { ProjectItem } from "../types";

export const initialProjects: ProjectItem[] = [
  {
    id: "my-app",
    name: "my-app",
    dot: "#4f83cc",
    icon: "code",
    sessions: [
      { id: "welcome", title: "Welcome", letter: "W" },
      { id: "login-bug", title: "Fix the login bug", letter: "F" },
    ],
  },
  {
    id: "website",
    name: "website",
    dot: "#7fb069",
    icon: "globe",
    sessions: [{ id: "landing", title: "Redesign the landing page", letter: "R" }],
  },
  {
    id: "scripts",
    name: "scripts",
    dot: "#e8a33d",
    icon: "terminal",
    sessions: [
      { id: "report", title: "Automate the daily report", letter: "A" },
      { id: "cleanup", title: "Clean up old files", letter: "C" },
    ],
  },
];

export const agents = ["Build", "Plan", "Explore"];

export const variants = ["Max", "High", "Medium", "Low"];
