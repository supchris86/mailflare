/**
 * Outbox: an email sent while the PC is offline waits here (on this PC) and goes out by itself once Post can reach
 * the server again. Checked every minute and whenever Windows says the network is back.
 */
import { toast } from "sonner";

import { api, errorMessage, type ComposeRequest } from "@/lib/api";
import { t } from "@/lib/i18n";
import { main } from "@/wailsjs/go/models";

const KEY = "post.outbox";
const listeners = new Set<() => void>();

function read(): ComposeRequest[] {
  try { return JSON.parse(window.localStorage.getItem(KEY) || "[]") as ComposeRequest[]; } catch { return []; }
}
function write(list: ComposeRequest[]) {
  try { window.localStorage.setItem(KEY, JSON.stringify(list)); } catch { /* storage off */ }
  listeners.forEach((l) => l());
}

export function outboxCount(): number { return read().length; }
export function onOutboxChange(l: () => void): () => void { listeners.add(l); return () => listeners.delete(l); }

export function addToOutbox(req: ComposeRequest) { write([...read(), req]); }

/** Errors that mean "no connection" rather than "the server said no". */
export function looksOffline(err: unknown): boolean {
  if (typeof navigator !== "undefined" && navigator.onLine === false) return true;
  const m = errorMessage(err).toLowerCase();
  return ["network", "connect", "dns", "timed out", "timeout", "unreachable", "offline", "no route"].some((w) => m.includes(w));
}

let flushing = false;
async function flush() {
  if (flushing) return;
  const list = read();
  if (list.length === 0) return;
  flushing = true;
  try {
    const left: ComposeRequest[] = [];
    let sent = 0;
    for (const req of list) {
      try {
        await api.sendEmail(main.ComposeRequest.createFrom(req));
        sent++;
      } catch (err) {
        if (looksOffline(err)) { left.push(req); continue; }
        // The server refused it: tell, and drop it (the draft is still in Drafts).
        toast.error(t("发件箱里的一封邮件发送失败：{0}", errorMessage(err)));
      }
    }
    write(left);
    if (sent) toast.success(t("已发送发件箱里的 {0} 封邮件", sent));
  } finally {
    flushing = false;
  }
}

export function startOutbox(): () => void {
  void flush();
  const timer = setInterval(() => void flush(), 60_000);
  const online = () => void flush();
  window.addEventListener("online", online);
  return () => { clearInterval(timer); window.removeEventListener("online", online); };
}
