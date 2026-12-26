"use client";

// Post: "Attach from Drive" in the web app's compose window, like Post for Windows. Browse Mailflare Drive (folders,
// search), tick files, and they're added as ordinary attachments (downloaded, then handed to compose's own
// attachment code, so size limits and uploads work as usual).

import { useEffect, useState } from "react";
import { ChevronLeft, FileText, Folder, HardDrive, Loader2 } from "@/components/icons";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Tooltip } from "@/components/ui/tooltip";
import { authFetch } from "@/lib/auth/client";

interface Item { id: string; kind: "folder" | "file"; name: string; size: number; contentType?: string; trashedAt?: string | null }

const kb = (n: number) => (n >= 1e6 ? `${(n / 1e6).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1e3))} KB`);

export function PostDriveAttach({ disabled, onFiles }: { disabled?: boolean; onFiles: (files: FileList) => void }) {
  const [open, setOpen] = useState(false);
  const [stack, setStack] = useState<{ id: string; name: string }[]>([]);
  const [items, setItems] = useState<Item[] | null>(null);
  const [q, setQ] = useState("");
  const [picked, setPicked] = useState<Record<string, Item>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const parent = stack.length ? stack[stack.length - 1].id : "";

  useEffect(() => {
    if (!open) return;
    let gone = false;
    setItems(null);
    const url = q.trim() ? `/api/drive/items?q=${encodeURIComponent(q.trim())}` : parent ? `/api/drive/items?parent=${encodeURIComponent(parent)}` : "/api/drive/items";
    const t = setTimeout(() => {
      void authFetch(url, { cache: "no-store" })
        .then(async (r) => { if (!r.ok) throw new Error(String(r.status)); return (await r.json()) as { items?: Item[] }; })
        .then((v) => { if (!gone) { setItems((v.items ?? []).filter((x) => !x.trashedAt)); setError(""); } })
        .catch(() => { if (!gone) { setItems([]); setError("Couldn't open Drive."); } });
    }, q ? 250 : 0);
    return () => { gone = true; clearTimeout(t); };
  }, [open, parent, q]);

  async function attach() {
    const list = Object.values(picked);
    if (!list.length) return;
    setBusy(true);
    try {
      const dt = new DataTransfer();
      for (const it of list) {
        const r = await authFetch(`/api/drive/items/${encodeURIComponent(it.id)}/content`);
        if (!r.ok) throw new Error(it.name);
        const blob = await r.blob();
        dt.items.add(new File([blob], it.name, { type: it.contentType || blob.type || "application/octet-stream" }));
      }
      onFiles(dt.files);
      setOpen(false); setPicked({}); setStack([]); setQ("");
    } catch (e) {
      setError(`Couldn't download ${e instanceof Error ? e.message : "a file"} from Drive.`);
    } finally {
      setBusy(false);
    }
  }

  const count = Object.keys(picked).length;
  return (
    <>
      <Tooltip label="Attach from Drive">
        <button
          type="button"
          aria-label="Attach from Drive"
          onClick={() => setOpen(true)}
          disabled={disabled}
          className="rounded-md p-1.5 text-neutral-500 hover:bg-neutral-100 hover:text-neutral-900 disabled:pointer-events-none disabled:opacity-50 max-md:px-2"
        >
          <HardDrive className="h-4 w-4" />
        </button>
      </Tooltip>
      <Dialog open={open} onOpenChange={(o) => { setOpen(o); if (!o) { setPicked({}); setError(""); } }}>
        <DialogContent className="max-w-lg">
          <DialogHeader><DialogTitle>Attach from Drive</DialogTitle></DialogHeader>
          <div className="flex items-center gap-2">
            {stack.length > 0 && !q && (
              <button type="button" className="rounded-md p-1.5 hover:bg-neutral-100" aria-label="Back" onClick={() => setStack((s) => s.slice(0, -1))}>
                <ChevronLeft className="h-4 w-4" />
              </button>
            )}
            <input
              value={q}
              onChange={(e) => setQ(e.target.value)}
              placeholder={stack.length ? `Search Drive (in ${stack[stack.length - 1].name})` : "Search Drive"}
              className="h-9 w-full rounded-md border border-neutral-200 bg-transparent px-3 text-sm outline-none focus:border-neutral-400"
            />
          </div>
          <div className="mt-2 max-h-80 min-h-40 overflow-y-auto rounded-md border border-neutral-200">
            {items === null ? (
              <div className="flex h-40 items-center justify-center text-neutral-500"><Loader2 className="h-5 w-5 animate-spin" /></div>
            ) : items.length === 0 ? (
              <div className="flex h-40 items-center justify-center text-sm text-neutral-500">{error || (q ? "Nothing matches." : "This folder is empty.")}</div>
            ) : (
              items.map((it) => (
                <button
                  key={it.id}
                  type="button"
                  onClick={() => {
                    if (it.kind === "folder") { setQ(""); setStack((s) => [...s, { id: it.id, name: it.name }]); return; }
                    setPicked((p) => { const n = { ...p }; if (n[it.id]) delete n[it.id]; else n[it.id] = it; return n; });
                  }}
                  className={`flex w-full items-center gap-3 border-b border-neutral-100 px-3 py-2 text-left text-sm last:border-b-0 hover:bg-neutral-50 ${picked[it.id] ? "bg-blue-50" : ""}`}
                >
                  {it.kind === "folder" ? <Folder className="h-4 w-4 shrink-0 text-amber-500" /> : <FileText className="h-4 w-4 shrink-0 text-neutral-500" />}
                  <span className="min-w-0 flex-1 truncate">{it.name}</span>
                  {it.kind === "file" && <span className="shrink-0 text-xs text-neutral-500">{kb(it.size)}</span>}
                  {it.kind === "file" && <input type="checkbox" readOnly checked={!!picked[it.id]} className="pointer-events-none" />}
                </button>
              ))
            )}
          </div>
          {error && items !== null && items.length > 0 && <p className="text-sm text-red-600">{error}</p>}
          <div className="mt-3 flex justify-end gap-2">
            <button type="button" className="rounded-md px-3 py-1.5 text-sm hover:bg-neutral-100" onClick={() => setOpen(false)}>Cancel</button>
            <button
              type="button"
              disabled={!count || busy}
              onClick={() => void attach()}
              className="inline-flex items-center gap-2 rounded-md bg-neutral-900 px-3 py-1.5 text-sm text-white disabled:opacity-50"
            >
              {busy && <Loader2 className="h-4 w-4 animate-spin" />}
              {count ? `Attach ${count}` : "Attach"}
            </button>
          </div>
        </DialogContent>
      </Dialog>
    </>
  );
}
