import type { Approval } from "./agent";
import { place } from "./remote.ts";

// OpenCode TUI permission modes (packages/tui/src/context/permission.tsx, fcee50d)
// plus a middle option for project edits with manual shell approval.
export type PermissionMode = "prompt" | "edits" | "autoaccept";

// Files that usually hold secrets are still shown before they reach a model.
const SECRET = /(^|[\\/"'\s])(\.env[\w.-]*|\.npmrc|\.pypirc|\.netrc|_netrc|\.pgpass|\.htpasswd|\.git-credentials|\.git[\\/]+config|\.ssh|\.aws|\.azure|\.kube|\.gnupg|\.docker[\\/]+config\.json|id_(rsa|dsa|ecdsa|ed25519)(_sk)?|credentials[\w.-]*|client_secret[\w.-]*|service[-_]?account[\w.-]*\.json|auth\.json|wp-config\.php|secrets?\.\w+|[\w.-]+\.(pem|key|ppk|pfx|p12|jks|keystore|kdbx|tfstate|ovpn))(?=$|[\\/"'\s])/i;
export function sensitive(action: Approval) {
  // Search output names the files its lines come from.
  return SECRET.test(action.label) || (action.kind === "share" && action.label.startsWith("search: ") && SECRET.test(action.text)) || (action.kind === "read" && SECRET.test(action.text ?? ""));
}

const LISTING = /^(Get-ChildItem|gci|ls|dir|Test-Path|Select-Object|Sort-Object|Measure-Object|Get-Location|pwd)(\s|$)/i;
const CONTENT = /^(Get-Content|gc|cat|type)\s/i;

// A short list of commands that can only look inside the project. Anything that could run code,
// write, leave the folder or print secrets is not recognised and is asked about as before.
// Git is one of them: even git status starts programs named in the settings of the repository.
export function onlyLooks(action: Approval, root = "") {
  const plain = (path: string) => path.replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();
  if (action.kind !== "run" || (action.label !== "PowerShell" && (!root || plain(action.label) !== plain(root)))) return false;
  const text = action.text.trim();
  if (!text || text.length > 300 || /[^\w\s.,\-/\\*|;"']/.test(text) || /\.\.|(^|[\s"'])[\\/]|[\r\n]/.test(text) || SECRET.test(text)) return false;
  return text.split(/[|;]/).map(part => part.trim()).every(part =>
    LISTING.test(part) || (CONTENT.test(part) && !part.includes("*")));
}

// "Allow in this chat" covers one tool. Web access covers public addresses only.
export function chatGrant(action: Approval): string | undefined {
  if (action.kind === "mcp") return "mcp:" + action.label;
  if (action.kind === "site") {
    // Pages of the project, or one address with its port.
    const address = /^https?:/i.test(action.label) ? action.label
      : /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?([/?#]|$)/i.test(action.label) ? "http://" + action.label : undefined;
    try { return "site:" + (address ? new URL(address).origin : "files"); } catch { return undefined; }
  }
  if (action.kind !== "web") return undefined;
  if (!/^https?:/i.test(action.label)) return "web";
  try {
    const host = new URL(action.label).hostname.toLowerCase().replace(/\.$/, "");
    const inside = !host.includes(".") || host.startsWith("[") || /^(0|10|127|169\.254|192\.168|172\.(1[6-9]|2\d|3[01]))\./.test(host) ||
      /\.(local|localhost|internal|lan|home|arpa)$/.test(host);
    return inside ? undefined : "web";
  } catch { return undefined; }
}

// The user chose the project folder, so ordinary reads inside it need no dialog, as in OpenCode.
export function automatic(mode: PermissionMode, agent: string, action: Approval, root?: string) {
  const full = mode === "autoaccept" && agent === "Build";
  // On a server every command asks: it runs as the ssh user, next to other projects.
  switch (action.kind) {
    case "read": return full || !sensitive(action);
    case "share": return full || (action.source === "file" && !sensitive(action));
    case "write": return full || (mode === "edits" && agent === "Build" && !/(^|[\\/\s])\.git([\\/]|$)/i.test(action.label));
    case "run": return full || (agent === "Build" && !place(root) && onlyLooks(action, root));
    // A query or an address leaves this computer, and a server tool may change anything.
    case "web": case "mcp": case "site": return full;
    default: return false;
  }
}
