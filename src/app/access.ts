import type { Approval } from "./agent";

// OpenCode TUI permission modes (packages/tui/src/context/permission.tsx, fcee50d)
// plus a middle option for project edits with manual shell approval.
export type PermissionMode = "prompt" | "edits" | "autoaccept";

export function automatic(mode: PermissionMode, agent: string, action: Approval) {
  if (agent !== "Build" || mode === "prompt") return false;
  switch (action.kind) {
    case "run": return mode === "autoaccept";
    case "share": return mode === "autoaccept" || (mode === "edits" && action.source === "file");
    case "read":
    case "write": return mode === "edits" || mode === "autoaccept";
    default: return false;
  }
}
