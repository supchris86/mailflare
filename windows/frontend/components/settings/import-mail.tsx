"use client";

/**
 * Post: Import from Outlook and Thunderbird (Settings → Account). Old mail goes into an account with its folders:
 * Outlook data files (.pst), the Thunderbird profiles found on this PC, and .mbox / .eml files. The work is done by the
 * core (`MailImport*`), which reports progress as `mailimport:progress`.
 */

import { useEffect, useMemo, useState } from "react";
import { CheckCircle2, FileArchive, FolderOpen, Loader2, Upload, X } from "lucide-react";
import { toast } from "sonner";

import { useI18n } from "@/components/locale-provider";
import { Card } from "@/components/settings/ui";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { api, errorMessage, onEvent, type Account } from "@/lib/api";
import { native } from "@/lib/mailflare";

interface TbFolder {
  account: string;
  folder: string;
  file: string;
  bytes: number;
}
interface Picked {
  kind: "pst" | "mbox" | "eml";
  path: string;
  folder: string;
  name: string;
  bytes: number;
}
interface Progress {
  imported: number;
  skipped: number;
  failed: number;
  current: string;
  done: boolean;
  error: string;
  filingOnServer: boolean;
}

const size = (n: number) =>
  n > 1e9 ? `${(n / 1e9).toFixed(1)} GB` : n > 1e6 ? `${(n / 1e6).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1e3))} KB`;

export function ImportMailCard() {
  useI18n();
  const [open, setOpen] = useState(false);
  return (
    <Card>
      <div className="flex items-center justify-between gap-3">
        <div className="min-w-0">
          <div className="text-sm font-medium">Import mail</div>
          <p className="text-muted-foreground text-xs">
            Bring in old mail from Outlook (.pst data files) or Thunderbird, with its folders, into any of your accounts.
          </p>
        </div>
        <Button size="sm" variant="outline" onClick={() => setOpen(true)}>
          <Upload className="size-4" />
          Import…
        </Button>
      </div>
      {open && <ImportDialog onClose={() => setOpen(false)} />}
    </Card>
  );
}

function ImportDialog({ onClose }: { onClose: () => void }) {
  useI18n();
  const [accounts, setAccounts] = useState<Account[]>([]);
  const [account, setAccount] = useState("");
  const [tb, setTb] = useState<TbFolder[] | null>(null);
  const [chosenTb, setChosenTb] = useState<Set<string>>(new Set());
  const [files, setFiles] = useState<Picked[]>([]);
  const [progress, setProgress] = useState<Progress | null>(null);
  const [starting, setStarting] = useState(false);

  useEffect(() => {
    api
      .listAccounts()
      .then((list) => {
        const own = (list ?? []).filter((a) => a.isPersonal);
        setAccounts(own);
        setAccount((cur) => cur || own.find((a) => a.primary)?.id || own[0]?.id || "");
      })
      .catch(() => {});
    native<{ thunderbird: TbFolder[]; running: boolean }>("MailImportSources")
      .then((r) => {
        setTb(r.thunderbird ?? []);
        if (r.running) setProgress({ imported: 0, skipped: 0, failed: 0, current: "", done: false, error: "", filingOnServer: false });
      })
      .catch(() => setTb([]));
    return onEvent("mailimport:progress", (p: Progress) => setProgress(p));
  }, []);

  const groups = useMemo(() => {
    const m = new Map<string, TbFolder[]>();
    for (const f of tb ?? []) m.set(f.account, [...(m.get(f.account) ?? []), f]);
    return [...m.entries()];
  }, [tb]);

  const toggle = (file: string) =>
    setChosenTb((cur) => {
      const next = new Set(cur);
      if (next.has(file)) next.delete(file);
      else next.add(file);
      return next;
    });

  const pick = async () => {
    try {
      const got = await native<Picked[]>("MailImportPickFiles");
      if (got?.length) setFiles((cur) => [...cur, ...got.filter((g) => !cur.some((c) => c.path === g.path))]);
    } catch (err) {
      toast.error(errorMessage(err));
    }
  };

  const start = async () => {
    const sources = [
      ...files.map((f) => ({ kind: f.kind, path: f.path, folder: f.folder })),
      ...(tb ?? []).filter((f) => chosenTb.has(f.file)).map((f) => ({ kind: "mbox", path: f.file, folder: f.folder })),
    ];
    setStarting(true);
    try {
      await native("MailImportStart", account, JSON.stringify(sources));
      setProgress({ imported: 0, skipped: 0, failed: 0, current: "", done: false, error: "", filingOnServer: false });
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setStarting(false);
    }
  };

  const nothing = files.length === 0 && chosenTb.size === 0;
  const running = progress && !progress.done;

  return (
    <Dialog open onOpenChange={(v) => !v && !running && onClose()}>
      <DialogContent className="sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>Import mail</DialogTitle>
          <DialogDescription>
            {progress
              ? progress.done
                ? "The import is finished."
                : "Importing. You can keep using Post; closing this window doesn't stop it."
              : "Choose what to bring in and which account it goes to. Inbox, Sent and Archive go to the same places; other folders become folders of the same name. Deleted, Junk and Drafts are left out."}
          </DialogDescription>
        </DialogHeader>

        {progress ? (
          <div className="flex flex-col gap-3 text-sm">
            <div className="flex items-center gap-2">
              {progress.done ? <CheckCircle2 className="text-primary size-5" /> : <Loader2 className="size-5 animate-spin" />}
              <span>
                {progress.imported.toLocaleString()} imported
                {progress.skipped > 0 && ` · ${progress.skipped.toLocaleString()} left out (deleted, junk, drafts or too large)`}
                {progress.failed > 0 && ` · ${progress.failed.toLocaleString()} failed`}
              </span>
            </div>
            {!progress.done && progress.current && <p className="text-muted-foreground truncate text-xs">From {progress.current}</p>}
            {progress.done && progress.filingOnServer && progress.imported > 0 && (
              <p className="text-muted-foreground text-xs">Mailflare is filing them now; they appear over the next few minutes.</p>
            )}
            {progress.error && <p className="text-destructive text-xs">{progress.error}</p>}
          </div>
        ) : (
          <div className="flex max-h-[55vh] flex-col gap-4 overflow-y-auto text-sm">
            <div className="flex flex-col gap-1">
              <span className="text-xs font-medium">Import into</span>
              <select
                className="border-input bg-background h-9 rounded-md border px-2 text-sm"
                value={account}
                onChange={(e) => setAccount(e.target.value)}
              >
                {accounts.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.name}
                  </option>
                ))}
              </select>
            </div>

            <div className="flex flex-col gap-2">
              <div className="flex items-center justify-between">
                <span className="text-xs font-medium">Outlook data files and mailbox files</span>
                <Button size="sm" variant="outline" onClick={pick}>
                  <FolderOpen className="size-4" />
                  Choose files…
                </Button>
              </div>
              {files.length === 0 ? (
                <p className="text-muted-foreground text-xs">
                  Outlook keeps its data file under Documents\Outlook Files (or export one in Outlook: File → Open &amp; Export → Import/Export →
                  Export to a file → Outlook Data File).
                </p>
              ) : (
                files.map((f) => (
                  <div key={f.path} className="flex items-center gap-2">
                    <FileArchive className="text-muted-foreground size-4 shrink-0" />
                    <span className="min-w-0 flex-1 truncate">{f.path.split(/[\\/]/).pop()}</span>
                    <span className="text-muted-foreground text-xs">{size(f.bytes)}</span>
                    <Button variant="ghost" size="icon" className="size-7" aria-label="Remove" onClick={() => setFiles((c) => c.filter((x) => x.path !== f.path))}>
                      <X className="size-3.5" />
                    </Button>
                  </div>
                ))
              )}
            </div>

            <div className="flex flex-col gap-2">
              <span className="text-xs font-medium">Thunderbird on this PC</span>
              {tb === null ? (
                <Loader2 className="size-4 animate-spin" />
              ) : groups.length === 0 ? (
                <p className="text-muted-foreground text-xs">No Thunderbird mail found on this PC.</p>
              ) : (
                groups.map(([acc, list]) => {
                  const all = list.every((f) => chosenTb.has(f.file));
                  return (
                    <div key={acc} className="flex flex-col gap-1">
                      <label className="flex items-center gap-2 font-medium">
                        <Checkbox
                          checked={all}
                          onCheckedChange={(v) =>
                            setChosenTb((cur) => {
                              const next = new Set(cur);
                              for (const f of list) {
                                if (v) next.add(f.file);
                                else next.delete(f.file);
                              }
                              return next;
                            })
                          }
                        />
                        {acc}
                      </label>
                      {list.map((f) => (
                        <label key={f.file} className="flex items-center gap-2 pl-6">
                          <Checkbox checked={chosenTb.has(f.file)} onCheckedChange={() => toggle(f.file)} />
                          <span className="min-w-0 flex-1 truncate">{f.folder}</span>
                          <span className="text-muted-foreground text-xs">{size(f.bytes)}</span>
                        </label>
                      ))}
                    </div>
                  );
                })
              )}
            </div>
          </div>
        )}

        <DialogFooter>
          {running ? (
            <>
              <Button variant="ghost" onClick={() => void native("MailImportCancel")}>
                Stop
              </Button>
              <Button onClick={onClose}>Hide</Button>
            </>
          ) : progress?.done ? (
            <Button onClick={onClose}>Done</Button>
          ) : (
            <>
              <Button variant="ghost" onClick={onClose}>
                Cancel
              </Button>
              <Button disabled={nothing || !account || starting} onClick={start}>
                {starting && <Loader2 className="size-4 animate-spin" />}
                Import
              </Button>
            </>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
