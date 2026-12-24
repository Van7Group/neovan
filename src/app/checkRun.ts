import { invoke } from "@tauri-apps/api/core";
import { type CheckResult, verdict } from "./check";

// Undefined when it was stopped.
export async function runCheck(root: string, command: string, stopped: () => boolean): Promise<CheckResult | undefined> {
  const id = crypto.randomUUID();
  let halted = false;
  const watch = setInterval(() => {
    if (halted || !stopped()) return;
    halted = true;
    void invoke("stop_check", { id }).catch(() => {});
  }, 200);
  try {
    const said = await invoke<string | null>("project_action", { root, action: { tool: "check", command, id } });
    return stopped() ? undefined : verdict(command, said ?? "");
  } catch (error) {
    return stopped() ? undefined : { command, ok: false, broken: true, output: String(error) };
  } finally { clearInterval(watch); }
}
