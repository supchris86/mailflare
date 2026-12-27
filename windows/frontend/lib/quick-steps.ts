/**
 * Quick Steps: one click runs several actions on the selected emails (mark read, flag, pin, categorize, move,
 * archive, delete), like Outlook's. Kept on this PC.
 */
export type QuickAction =
  | { kind: "read" }
  | { kind: "unread" }
  | { kind: "flag" }
  | { kind: "pin" }
  | { kind: "label"; label: string }
  | { kind: "move"; accountId: string; mailboxId: string; name: string }
  | { kind: "archive" }
  | { kind: "trash" };

export interface QuickStep {
  id: string;
  name: string;
  actions: QuickAction[];
}

const KEY = "post.quickSteps";
const listeners = new Set<() => void>();

const DEFAULTS: QuickStep[] = [
  { id: "done", name: "完成", actions: [{ kind: "read" }, { kind: "archive" }] },
  { id: "followup", name: "稍后跟进", actions: [{ kind: "flag" }, { kind: "pin" }] },
];

export function loadQuickSteps(): QuickStep[] {
  try {
    const raw = window.localStorage.getItem(KEY);
    if (raw) return JSON.parse(raw) as QuickStep[];
  } catch { /* fall back to the defaults */ }
  return DEFAULTS;
}

export function saveQuickSteps(steps: QuickStep[]): void {
  try { window.localStorage.setItem(KEY, JSON.stringify(steps)); } catch { /* storage off */ }
  listeners.forEach((l) => l());
}

export function onQuickStepsChange(l: () => void): () => void {
  listeners.add(l);
  return () => listeners.delete(l);
}

/** The order actions run in: marks first, then at most one action that takes the email away. */
export function orderedActions(actions: QuickAction[]): QuickAction[] {
  const leaves = (a: QuickAction) => a.kind === "move" || a.kind === "archive" || a.kind === "trash";
  const last = actions.filter(leaves).slice(-1);
  return [...actions.filter((a) => !leaves(a)), ...last];
}

export function newStepId(): string {
  return Math.random().toString(36).slice(2, 10);
}

/** Undo send: how long a sent email waits so it can be called back (0 = off). */
const UNDO_KEY = "post.undoSendSeconds";
export function undoSendSeconds(): number {
  try {
    const v = window.localStorage.getItem(UNDO_KEY);
    return v === null ? 10 : Math.max(0, Math.min(60, Number(v) || 0));
  } catch { return 10; }
}
export function setUndoSendSeconds(v: number): void {
  try { window.localStorage.setItem(UNDO_KEY, String(v)); } catch { /* storage off */ }
}
