const TEXT_EXT = /\.(txt|md|json|ts|tsx|js|jsx|css|csv|html|xml|yml|yaml|toml|py|rs|go|java|c|cpp|h|sh|ps1)$/i;

export function canReadAttachment(file: File) {
  return file.size <= 100_000 && (file.type.startsWith("text/") || TEXT_EXT.test(file.name));
}

// Keep the instruction once, ahead of the file data. File contents stay out of chat storage.
export async function attachmentPrompt(text: string, label: string, files: readonly File[]) {
  const parts = text ? [text, label] : [label];
  for (const file of files) {
    if (!canReadAttachment(file)) continue;
    try {
      const contents = (await file.text()).slice(0, 8_000);
      if (contents) parts.push("--- " + file.name + " ---\n" + contents);
    } catch {
      // The file may have been moved after selection. Its name is already in the label.
    }
  }
  return parts.join("\n\n");
}
