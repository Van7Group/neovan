// Keys saved by earlier versions in the storage of the interface go to the system's own key storage.
// A provider may have several. The native side ignores one it already has.
export async function moveKeys(records: { id: string; provider?: string; secret: string }[],
  send: (provider: string, key: string) => Promise<string[]>, remove: (id: string) => void): Promise<string[] | undefined> {
  let ids: string[] | undefined;
  for (const { id, provider, secret } of records) {
    if (!provider || !["openai", "groq", "openrouter"].includes(provider)) continue;
    ids = await send(provider, secret);
    // Only a key that has arrived is taken away here.
    remove(id);
  }
  return ids;
}
