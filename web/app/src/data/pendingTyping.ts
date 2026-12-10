// IndexedDB can't be trusted to finish while a page unloads, so the editor also keeps its latest text here,
// synchronously, as the page hides; opening the speech again stages it as a draft.
const prefix = "dgn:typing:";
const key = (scriptID: string) => prefix + scriptID;

export function keepTyping(scriptID: string, body: string): void {
  try { localStorage.setItem(key(scriptID), body); } catch { /* storage blocked or full: the IndexedDB stage still runs */ }
}
export function forgetTyping(scriptID: string): void {
  try { localStorage.removeItem(key(scriptID)); } catch { /* nothing kept */ }
}
export function keptTyping(scriptID: string): string | undefined {
  try { return localStorage.getItem(key(scriptID)) ?? undefined; } catch { return undefined; }
}
/** Removing everything from the device removes kept typing too. */
export function forgetAllTyping(storage: Pick<Storage, "length" | "key" | "removeItem">): void {
  const keys: string[] = [];
  for (let i = 0; i < storage.length; i++) { const k = storage.key(i); if (k?.startsWith(prefix)) keys.push(k); }
  for (const k of keys) storage.removeItem(k);
}
