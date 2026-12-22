import type { Approval } from "./agent";

// OpenCode TUI permission modes (packages/tui/src/context/permission.tsx, fcee50d)
// plus a middle option for project edits with manual shell approval.
export type PermissionMode = "prompt" | "edits" | "autoaccept";

// Files that usually hold secrets are still shown before they reach a model.
const SECRET = /(^|[\\/"'\s])(\.env[\w.-]*|\.npmrc|\.netrc|\.ssh|\.aws|id_rsa|id_ed25519|credentials[\w.-]*|secrets?\.\w+|[\w.-]+\.(pem|key|pfx|p12|kdbx))(?=$|[\\/"'\s])/i;
export function sensitive(action: Approval) {
  return SECRET.test(action.label) || (action.kind === "read" && SECRET.test(action.text ?? ""));
}

// The user chose the project folder, so ordinary reads inside it need no dialog, as in OpenCode.
export function automatic(mode: PermissionMode, agent: string, action: Approval) {
  const full = mode === "autoaccept" && agent === "Build";
  switch (action.kind) {
    case "read": return full || !sensitive(action);
    case "share": return full || (action.source === "file" && !sensitive(action));
    case "write": return full || (mode === "edits" && agent === "Build");
    case "run": return full;
    default: return false;
  }
}
