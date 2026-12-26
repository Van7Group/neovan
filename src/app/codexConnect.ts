import type { CodexAccount, CodexProfile } from "./codex";

interface Steps {
  profiles: () => Promise<CodexProfile[]>;
  account: (id: string) => Promise<CodexAccount>;
  create: (name: string) => Promise<CodexProfile | undefined>;
}

// One press: an account that is signed in is used as it is. Otherwise an empty NeoVan profile is
// taken or made, and the caller starts the sign-in there. Profiles of other programs are never signed in.
export async function findAccount(steps: Steps, chosen: string, another: boolean): Promise<{ id: string; signIn: boolean } | undefined> {
  const rows = await steps.profiles();
  let empty: string | undefined;
  const order = [...rows].sort((a, b) => Number(b.id === chosen) - Number(a.id === chosen));
  for (const { id } of order) {
    const own = /^nv\d+$/.test(id);
    if (another && !own) continue;
    let account: CodexAccount;
    try { account = await steps.account(id); }
    // Without the program itself no profile can work.
    catch (error) { if (String(error) === "cli") throw error; continue; }
    if (account.signedIn && !another) return { id, signIn: false };
    if (!account.signedIn && own) empty ??= id;
    if (empty && another) break;
  }
  if (empty) return { id: empty, signIn: true };
  const names = new Set(rows.map(p => p.name));
  let name = "ChatGPT";
  for (let n = 2; names.has(name); n++) name = "ChatGPT " + n;
  const made = await steps.create(name);
  return made && { id: made.id, signIn: true };
}
