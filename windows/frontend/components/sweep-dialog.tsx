"use client";

import { t } from "@/lib/i18n";
import { useI18n } from "@/components/locale-provider";

import { useEffect, useMemo, useState } from "react";
import { Loader2 } from "lucide-react";
import { toast } from "sonner";

import { OptionSelect } from "@/components/option-select";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { mailboxLabel, mailboxTreeOrder } from "@/components/mailbox-tree";
import { api, errorMessage, type EmailSummary, type Mailbox } from "@/lib/api";

type Mode = "all" | "keepLatest" | "older10";
const TRASH = "__trash__";
const ARCHIVE = "__archive__";

/**
 * Sweep (as in Outlook): clear out everything from one sender in this folder at once: all of it, all but the newest,
 * or what's older than 10 days, moved to a folder, the archive or Deleted.
 */
export function SweepDialog({ email, mailboxId, mailboxes, onClose, onDone }: {
  email: EmailSummary | null; mailboxId: string; mailboxes: Mailbox[]; onClose: () => void; onDone: () => void;
}) {
  useI18n();
  const sender = email?.from?.[0];
  const address = (sender?.email ?? "").toLowerCase();
  const [mode, setMode] = useState<Mode>("all");
  const [target, setTarget] = useState(TRASH);
  const [found, setFound] = useState<EmailSummary[] | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    setFound(null);
    if (!email || !address) return;
    let live = true;
    api.listEmails(email.accountId, mailboxId, 0, 5000)
      .then((list) => { if (live) setFound(list.filter((e) => (e.from?.[0]?.email ?? "").toLowerCase() === address)); })
      .catch((err) => { if (live) { toast.error(errorMessage(err)); setFound([]); } });
    return () => { live = false; };
  }, [email, address, mailboxId]);

  const picked = useMemo(() => {
    if (!found) return [];
    const byDate = [...found].sort((a, b) => new Date(b.receivedAt).getTime() - new Date(a.receivedAt).getTime());
    if (mode === "keepLatest") return byDate.slice(1);
    if (mode === "older10") { const cut = Date.now() - 10 * 86_400_000; return byDate.filter((e) => new Date(e.receivedAt).getTime() < cut); }
    return byDate;
  }, [found, mode]);

  const folders = mailboxTreeOrder(mailboxes).filter((m) => m.id !== mailboxId && !["drafts", "scheduled", "trash", "archive"].includes(m.kind));

  async function run() {
    if (!email || picked.length === 0) return;
    setBusy(true);
    const ids = picked.map((e) => e.id);
    try {
      if (target === TRASH) await api.trashEmails(email.accountId, ids);
      else if (target === ARCHIVE) await api.archiveEmails(email.accountId, ids);
      else await api.moveEmails(email.accountId, ids, target);
      toast.success(t("已清理 {0} 封邮件", ids.length));
      onDone();
      onClose();
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog open={!!email} onOpenChange={(o) => { if (!o) onClose(); }}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>{t("清理")}</DialogTitle>
          <DialogDescription>
            {found === null ? t("正在查找来自 {0} 的邮件…", sender?.name || address) : t("这个文件夹里有 {0} 封来自 {1} 的邮件。", found.length, sender?.name || address)}
          </DialogDescription>
        </DialogHeader>
        <div className="flex flex-col gap-2 text-sm">
          {([
            ["all", t("移动这个发件人的所有邮件")],
            ["keepLatest", t("只保留最新的一封，移动其余的")],
            ["older10", t("移动超过 10 天的邮件")],
          ] as const).map(([m, label]) => (
            <label key={m} className="flex cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 hover:bg-muted">
              <input type="radio" name="sweep" checked={mode === m} onChange={() => setMode(m)} />
              {label}
            </label>
          ))}
          <div className="mt-2 flex items-center gap-2">
            <span className="shrink-0">{t("移到")}</span>
            <OptionSelect value={target} onChange={setTarget} className="flex-1"
              options={[[TRASH, t("已删除")], [ARCHIVE, t("归档")], ...folders.map((f) => [f.id, mailboxLabel(f)] as const)]} />
          </div>
        </div>
        <DialogFooter>
          <Button variant="ghost" onClick={onClose}>{t("取消")}</Button>
          <Button onClick={run} disabled={busy || found === null || picked.length === 0}>
            {busy && <Loader2 className="animate-spin" />}
            {t("清理 {0} 封", picked.length)}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
