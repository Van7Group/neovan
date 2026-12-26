// Projects on a server are written as ssh://host/absolute/path. The host is a name
// from the user's ~/.ssh/config. The same form is read in src-tauri/src/remote.rs.
export function place(root?: string) {
  const found = /^ssh:\/\/([^/]+)(\/.+)$/.exec(root ?? "");
  return found ? { host: found[1], dir: found[2] } : undefined;
}

// The engine of a server has no accounts of this computer, only the free models.
export const freeModel = (id: string) => id.startsWith("opencode/");

// Pauses are kept per profile. A server has its own address, so it counts as one more profile.
export function hostProfile(host: string) {
  let sum = 0;
  for (const char of host) sum = (sum * 31 + char.codePointAt(0)!) % 1_000_003;
  return 100 + sum % 156;
}

const PROBLEMS = {
  ssh: "serverLost", ssh_client: "serverNoSsh", ssh_host: "serverNoHost", ssh_key: "serverKey", ssh_login: "serverLogin",
  ssh_engine: "serverNoEngine", ssh_folder: "serverFolder", ssh_python: "serverNoPython", ssh_path: "serverPath", ssh_temp: "serverTemp",
} as const;

export const serverFailure = (error: unknown): error is `ssh${string}` =>
  typeof error === "string" && /^ssh(_[a-z]+)?$/.test(error);

// The words for a code of the native side. Other errors are shown as they come.
export function serverProblem(error: unknown): typeof PROBLEMS[keyof typeof PROBLEMS] | undefined {
  if (!serverFailure(error)) return undefined;
  return error in PROBLEMS ? PROBLEMS[error as keyof typeof PROBLEMS] : "serverLost";
}

// The native side names problems with files and folders in English. Here they become words for the user.
const FILES: [RegExp, "gitNoPreview" | "fileOutside" | "fileChanged" | "fileReadOnly" | "folderMoved" | "folderReopen" | "folderBad" | "fileFailed"][] = [
  [/^(Restricted name|Expected |Links are not)/, "gitNoPreview"],
  [/^(Invalid relative path|Path outside project)/, "fileOutside"],
  [/^File changed since preview/, "fileChanged"],
  [/^Read only/, "fileReadOnly"],
  [/^Project directory changed/, "folderMoved"],
  [/^Reopen this folder/, "folderReopen"],
  [/^(Select a project directory|Unsupported folder name)/, "folderBad"],
  [/\(os error \d+\)|^File error/, "fileFailed"],
];
export const fileProblem = (error: unknown) => FILES.find(([words]) => words.test(String(error)))?.[1];
