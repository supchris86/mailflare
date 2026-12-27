/**
 * Ignore conversation (as in Outlook): a muted thread's emails, and any reply that arrives later, go to Deleted.
 * Kept on this PC as "<account>/<threadId>" keys.
 */
const KEY = "post.ignoredThreads";

function read(): Set<string> {
  try { return new Set(JSON.parse(window.localStorage.getItem(KEY) || "[]") as string[]); } catch { return new Set(); }
}

function write(s: Set<string>): void {
  // The newest 500 are plenty; old threads drop off.
  try { window.localStorage.setItem(KEY, JSON.stringify([...s].slice(-500))); } catch { /* storage off */ }
}

export function isIgnored(accountId: string, threadId: string | undefined): boolean {
  return !!threadId && read().has(`${accountId}/${threadId}`);
}

export function ignoreThread(accountId: string, threadId: string): void {
  const s = read(); s.add(`${accountId}/${threadId}`); write(s);
}

export function unignoreThread(accountId: string, threadId: string): void {
  const s = read(); s.delete(`${accountId}/${threadId}`); write(s);
}

export function ignoredKeys(): Set<string> {
  return read();
}
