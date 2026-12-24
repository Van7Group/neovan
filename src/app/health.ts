// The state of a server, as remote.py reports it, and what in it needs a person.
export interface Health {
  disks: { path: string; total: number; free: number; percent: number; files: number }[];
  memory: { total: number; free: number };
  load: number;
  cores: number;
  uptime: number;
  // Null when the server has no systemd or docker, or does not let this user look.
  failed: string[] | null;
  containers: { name: string; state: string }[] | null;
  restart: boolean;
}

export const fullDisk = (disk: Health["disks"][number]) => disk.percent >= 90;
export const manyFiles = (disk: Health["disks"][number]) => disk.files >= 90;
export const lowMemory = ({ memory }: Health) => memory.total > 0 && memory.free / memory.total < 0.1;
export const overloaded = ({ load, cores }: Health) => load > cores * 2;

export const problemCount = (health: Health) =>
  health.disks.filter(disk => fullDisk(disk) || manyFiles(disk)).length + Number(lowMemory(health)) + Number(overloaded(health))
  + (health.failed?.length ?? 0) + (health.containers?.length ?? 0);

export const gigabytes = (bytes: number) => bytes / 1024 ** 3;

// The task for the agent. Names come from the server, so they are plain data in quotes.
export function healthPrompt(host: string, health: Health) {
  const size = (bytes: number) => gigabytes(bytes).toFixed(1) + " GB";
  const found = [
    ...health.disks.flatMap(disk => [
      fullDisk(disk) && `Disk ${JSON.stringify(disk.path)} is ${disk.percent}% full, ${size(disk.free)} free of ${size(disk.total)}.`,
      manyFiles(disk) && `Disk ${JSON.stringify(disk.path)} has used ${disk.files}% of its inodes.`]),
    lowMemory(health) && `Only ${size(health.memory.free)} of ${size(health.memory.total)} memory is available.`,
    overloaded(health) && `The load is ${health.load.toFixed(1)} on ${health.cores} cores.`,
    ...(health.failed ?? []).map(name => `The systemd service ${JSON.stringify(name)} has failed.`),
    ...(health.containers ?? []).map(({ name, state }) => `The docker container ${JSON.stringify(name)} is ${state}.`),
  ].filter(Boolean);
  return `The app checked the server ${JSON.stringify(host)} and found:\n${found.map(line => "- " + line).join("\n")}\n\n`
    + "Find the cause of each problem. Only look: read logs and states with commands that change nothing, and do not print passwords or keys. "
    + "Do not restart, delete, install or edit anything yet. Then explain in plain words what is broken, what it affects and what you suggest, "
    + "most important first, and ask which of the fixes to make. Other projects may live on this server.";
}
