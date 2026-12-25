"use client";

// Post: "Attach from Drive" in compose. Browse Mailflare Drive, pick files, and they're attached like files
// dropped from Explorer (the core downloads them, then uploads them as attachments).

import { useCallback, useEffect, useState } from "react";
import { ChevronRight, Folder, HardDrive, Loader2, Search, X } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { api, errorMessage, type FileNode, type UploadedAttachment } from "@/lib/api";
import { fileIcon } from "@/lib/file-icon";
import { fileSize } from "@/lib/format";
import { DRIVE_ACCOUNT, native } from "@/lib/mailflare";
import { cn } from "@/lib/utils";

export function DrivePicker({
  open,
  onOpenChange,
  accountId,
  onAttached,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  accountId: string;
  onAttached: (list: UploadedAttachment[]) => void;
}) {
  const [folder, setFolder] = useState("");
  const [path, setPath] = useState<FileNode[]>([]);
  const [nodes, setNodes] = useState<FileNode[]>([]);
  const [query, setQuery] = useState("");
  const [picked, setPicked] = useState<Map<string, FileNode>>(new Map());
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const load = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const q = query.trim();
      const [list, crumbs] = await Promise.all([
        q ? api.searchFiles(DRIVE_ACCOUNT, q) : api.listFiles(DRIVE_ACCOUNT, folder),
        folder && !q ? api.filePath(DRIVE_ACCOUNT, folder) : Promise.resolve([]),
      ]);
      const sorted = [...(list ?? [])].sort(
        (a, b) => Number(b.isDirectory) - Number(a.isDirectory) || a.name.localeCompare(b.name),
      );
      setNodes(sorted);
      setPath(crumbs ?? []);
    } catch (err) {
      const msg = errorMessage(err);
      setError(/\b2260\b/.test(msg) ? "Sign in to Drive first: open Drive in the left rail." : msg);
      setNodes([]);
    } finally {
      setLoading(false);
    }
  }, [folder, query]);

  useEffect(() => {
    if (!open) return;
    const t = setTimeout(load, query ? 200 : 0);
    return () => clearTimeout(t);
  }, [open, load, query]);

  useEffect(() => {
    if (!open) {
      setPicked(new Map());
      setQuery("");
    }
  }, [open]);

  function toggle(n: FileNode) {
    setPicked((prev) => {
      const next = new Map(prev);
      if (next.has(n.id)) next.delete(n.id);
      else next.set(n.id, n);
      return next;
    });
  }

  async function attach() {
    setBusy(true);
    setError("");
    try {
      const list = await native<UploadedAttachment[] | null>("DriveAttach", accountId, [...picked.keys()]);
      onAttached(list ?? []);
      onOpenChange(false);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  const total = [...picked.values()].reduce((s, n) => s + (n.size || 0), 0);

  return (
    <Dialog open={open} onOpenChange={(o) => !busy && onOpenChange(o)}>
      <DialogContent className="flex max-h-[80vh] flex-col sm:max-w-xl">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <HardDrive className="text-muted-foreground size-4" /> Attach from Drive
          </DialogTitle>
        </DialogHeader>

        <div className="relative">
          <Search className="text-muted-foreground pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2" />
          <Input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search Drive" className="h-8 pr-8 pl-8" />
          {query && (
            <button
              type="button"
              aria-label="Clear search"
              onClick={() => setQuery("")}
              className="text-muted-foreground hover:text-foreground absolute top-1/2 right-2 -translate-y-1/2"
            >
              <X className="size-3.5" />
            </button>
          )}
        </div>

        {!query && (
          <nav className="flex min-w-0 flex-wrap items-center gap-0.5 text-sm" aria-label="Folder">
            <button type="button" className={cn("rounded px-1.5 py-0.5 hover:bg-accent", !folder && "font-medium")} onClick={() => setFolder("")}>
              My Drive
            </button>
            {path.map((p, i) => (
              <span key={p.id} className="flex min-w-0 items-center gap-0.5">
                <ChevronRight className="text-muted-foreground size-3.5 shrink-0" />
                <button
                  type="button"
                  className={cn("truncate rounded px-1.5 py-0.5 hover:bg-accent", i === path.length - 1 && "font-medium")}
                  onClick={() => setFolder(p.id)}
                >
                  {p.name}
                </button>
              </span>
            ))}
          </nav>
        )}

        <div className="border-border min-h-64 flex-1 overflow-y-auto rounded-md border">
          {loading ? (
            <div className="text-muted-foreground flex h-64 items-center justify-center">
              <Loader2 className="size-5 animate-spin" />
            </div>
          ) : error ? (
            <p className="text-destructive p-4 text-sm">{error}</p>
          ) : nodes.length === 0 ? (
            <p className="text-muted-foreground p-4 text-sm">{query ? "Nothing matches." : "This folder is empty."}</p>
          ) : (
            <ul className="divide-border divide-y">
              {nodes.map((n) => {
                if (n.isDirectory) {
                  return (
                    <li key={n.id}>
                      <button
                        type="button"
                        onClick={() => {
                          setQuery("");
                          setFolder(n.id);
                        }}
                        className="hover:bg-accent flex w-full items-center gap-3 px-3 py-2 text-left text-sm"
                      >
                        <Folder className="text-primary size-4 shrink-0" />
                        <span className="min-w-0 flex-1 truncate">{n.name}</span>
                        <ChevronRight className="text-muted-foreground size-4" />
                      </button>
                    </li>
                  );
                }
                const { icon: Icon, className } = fileIcon(n.name, n.contentType);
                return (
                  <li key={n.id}>
                    <label className="hover:bg-accent flex cursor-pointer items-center gap-3 px-3 py-2 text-sm">
                      <Checkbox checked={picked.has(n.id)} onCheckedChange={() => toggle(n)} />
                      <Icon className={cn("size-4 shrink-0", className)} />
                      <span className="min-w-0 flex-1 truncate">{n.name}</span>
                      <span className="text-muted-foreground text-xs tabular-nums">{fileSize(n.size)}</span>
                    </label>
                  </li>
                );
              })}
            </ul>
          )}
        </div>

        <DialogFooter className="items-center sm:justify-between">
          <span className="text-muted-foreground text-xs">
            {picked.size ? `${picked.size} selected · ${fileSize(total)}` : "Pick the files to attach."}
          </span>
          <div className="flex gap-2">
            <Button variant="outline" onClick={() => onOpenChange(false)} disabled={busy}>
              Cancel
            </Button>
            <Button onClick={attach} disabled={busy || picked.size === 0}>
              {busy && <Loader2 className="size-4 animate-spin" />}Attach
            </Button>
          </div>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
