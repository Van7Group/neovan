import type { Outcome } from "./providerStore";

export type ProfileUsage = {
  sent: number; completed: number; failed: number; stopped: number; limited: number;
  last: "done" | "failed" | "stopped" | "limited"; at: number; model: string;
};

export function totalUsage(usage: Record<number, ProfileUsage>) {
  const total = {sent:0, completed:0, stopped:0, failed:0, limited:0};
  for (const row of Object.values(usage)) {
    for (const key of Object.keys(total) as (keyof typeof total)[]) total[key] += row[key];
  }
  return total;
}

export function recordTurn(previous: ProfileUsage | undefined, outcome: Outcome, model: string, at: number): ProfileUsage {
  const last = outcome === "ok" ? "done" : outcome === "cancelled" ? "stopped" :
    outcome === 429 || typeof outcome === "object" ? "limited" : "failed";
  return {
    sent: (previous?.sent ?? 0) + 1,
    completed: (previous?.completed ?? 0) + Number(last === "done"),
    failed: (previous?.failed ?? 0) + Number(last === "failed"),
    stopped: (previous?.stopped ?? 0) + Number(last === "stopped"),
    limited: (previous?.limited ?? 0) + Number(last === "limited"),
    last, at, model,
  };
}
