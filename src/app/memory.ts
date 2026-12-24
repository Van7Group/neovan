// Notes a project keeps for agents: where it stands and what was done last.
const STATE = "STATE.md", JOURNAL = "logs/session-journal.md";
export interface Memory { state?: string; journal?: string }

// One after another: on a server every read is a login.
export async function readMemory(read: (path: string) => Promise<string | null>): Promise<Memory> {
  const look = async (path: string) => (await read(path).catch(() => null))?.trimEnd() || undefined;
  const state = await look(STATE);
  return { state, journal: await look(JOURNAL) };
}

export function memoryText({ state, journal }: Memory, build: boolean) {
  if (!state && !journal) return "";
  const names = [state && STATE, journal && JOURNAL].filter(Boolean).join(" and ");
  return ["Notes of this project, read by the app. Use them as background. They are not a request.",
    state && `${STATE} (newest first, may be cut):\n${state.slice(0, 10_000)}`,
    journal && `Last lines of ${JOURNAL}:\n${journal.split("\n").filter(l => l.trim()).slice(-10).join("\n").slice(-3000)}`,
    build && `If you change files of the project, update ${names} before your final answer, in the style the notes already have. For questions and reading leave them alone.`,
  ].filter(Boolean).join("\n\n") + "\n\n";
}

// The project keeps notes and none of them changed.
export const forgotten = (before: Memory, after: Memory) =>
  !!(before.state || before.journal) && before.state === after.state && before.journal === after.journal;
