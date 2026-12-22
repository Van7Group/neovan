// Refresh the provider list from models.dev: node scripts/gen-providers.mjs [local api.json]
import fs from "node:fs";
const raw = process.argv[2] ? fs.readFileSync(process.argv[2], "utf8") : await (await fetch("https://models.dev/api.json")).text();
const rows = Object.entries(JSON.parse(raw))
  // One key is enough to connect. Clouds that need accounts or regions are left out.
  .filter(([id, p]) => /^[a-z0-9][a-z0-9_.-]{0,59}$/.test(id) && !id.startsWith("opencode") && Object.keys(p.models).length
    && (id === "google" || p.env.filter(name => !/_KEY$|TOKEN$|_PAT$/.test(name)).length === 0 && p.env.length === 1))
  .map(([id, p]) => {
    const local = /^http:\/\/(127\.0\.0\.1|localhost)/.test(p.api ?? "");
    return [id, p.name, /^https:\/\//.test(p.doc ?? "") ? p.doc : "", ...(local ? [1] : [])];
  }).sort((a, b) => a[1].localeCompare(b[1], "en"));
fs.writeFileSync("src/data/providers.json", "[\n" + rows.map(r => JSON.stringify(r)).join(",\n") + "\n]\n");
console.log(rows.length, "providers");
