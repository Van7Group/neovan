export interface McpServer { name: string; target: string; enabled: boolean; secrets: string[] }

// One NAME=value per line. Undefined when a line is not of that form.
export function parseSecrets(text: string): Record<string, string> | undefined {
  const values: Record<string, string> = {};
  for (const line of text.split(/\r?\n/)) {
    if (!line.trim()) continue;
    const match = /^\s*([A-Za-z0-9_-]+)\s*=\s*(.*\S)\s*$/.exec(line);
    if (!match) return undefined;
    values[match[1]] = match[2];
  }
  return values;
}
