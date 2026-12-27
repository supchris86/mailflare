"use client";

// Post for Windows: Package Tracking, natively. The same packages as mail.williamsfyi.com/packages (the Worker finds
// them in shipping emails as they arrive, and in the last weeks of mail): arriving today, on the way, delivered,
// with each package's progress, history and a link to the carrier's tracking page.

import { useCallback, useEffect, useState } from "react";
import { Archive, ArchiveRestore, ExternalLink, History, Loader2, Package, Pencil, Plus, RefreshCw, Trash2 } from "lucide-react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { openExternal } from "@/lib/external";
import { native } from "@/lib/mailflare";
import { cn } from "@/lib/utils";

export interface Pkg {
  id: string; carrier: string; carrierName: string; number: string; title: string; store: string; status: string; statusText: string;
  eta: number | null; created: number; updated: number; deliveredAt?: number; archived?: boolean; url: string;
  events: { at: number; status: string; text: string }[];
}
interface State { packages: Pkg[]; scannedAt: number; added?: number }

const STEPS = ["ordered", "in_transit", "out_for_delivery", "delivered"];
const STEP_TEXT = ["Ordered", "Shipped", "Out for delivery", "Delivered"];
export const BADGE: Record<string, [string, string, string]> = {
  ups: ["UPS", "#4e2a1e", "#ffb500"], usps: ["USPS", "#333366", "#fff"], fedex: ["FedEx", "#4d148c", "#ff6600"], dhl: ["DHL", "#ffcc00", "#d40511"],
  amazon: ["amzn", "#232f3e", "#ff9900"], ontrac: ["OnTrac", "#0066b3", "#fff"], lasership: ["LS", "#0066b3", "#fff"],
};
export const STATUS_COLOR: Record<string, string> = { delivered: "text-green-600", out_for_delivery: "text-primary", exception: "text-red-600", in_transit: "text-amber-600" };
const errText = (e: unknown) => String(e instanceof Error ? e.message : e).replace(/^\d+\s*/, "");

export const packagesCall = <T,>(op: string, body?: unknown) => native<T>("PackagesCall", op, body === undefined ? "" : JSON.stringify(body));

/** The carrier's day as "today", "tomorrow", "Mon, Dec 29" (ETAs are UTC midnights of a calendar day). */
export function dayText(ms?: number | null) {
  if (!ms) return "";
  const d = new Date(ms), now = new Date();
  const local = new Date(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate());
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const diff = Math.round((+local - +today) / 86400000);
  if (diff === 0) return "today";
  if (diff === 1) return "tomorrow";
  if (diff === -1) return "yesterday";
  return local.toLocaleDateString([], { weekday: "short", month: "short", day: "numeric" });
}
export interface EtaInfo { tone: "soon" | "today" | "late" | "delivered"; kicker: string; big: string; low: string; day: Date; live?: boolean }

/** The ETA as the card's headline: "Arriving / Tomorrow / Mon, Dec 29 · in 2 days", or how and when it was delivered. */
export function etaInfo(p: Pkg): EtaInfo | null {
  const now = new Date();
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const fromEta = (ms: number) => { const d = new Date(ms); return new Date(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()); };
  const fromTime = (ms: number) => { const d = new Date(ms); return new Date(d.getFullYear(), d.getMonth(), d.getDate()); };
  const diff = (d: Date) => Math.round((+d - +today) / 86400000);
  const weekday = (d: Date) => d.toLocaleDateString([], { weekday: "long" });
  const long = (d: Date) => d.toLocaleDateString([], { weekday: "long", month: "long", day: "numeric" });
  const short = (d: Date) => d.toLocaleDateString([], { month: "short", day: "numeric" });
  if (p.status === "delivered") {
    const d = fromTime(p.deliveredAt ?? p.updated), n = diff(d);
    return { tone: "delivered", kicker: "Delivered", big: n === 0 ? "Today" : n === -1 ? "Yesterday" : n > -7 ? weekday(d) : short(d), low: long(d), day: d };
  }
  if (p.status === "out_for_delivery") return { tone: "today", kicker: "Arriving", big: "Today", low: "Out for delivery", day: today, live: true };
  if (!p.eta) return null;
  const d = fromEta(p.eta), k = diff(d);
  if (k < 0) return { tone: "late", kicker: "Was expected", big: short(d), low: p.status === "exception" ? p.statusText || "There's a delay" : "Running late", day: d };
  if (k === 0) return { tone: "today", kicker: "Arriving", big: "Today", low: long(d), day: d };
  return { tone: "soon", kicker: "Arriving", big: k === 1 ? "Tomorrow" : k < 7 ? weekday(d) : short(d), low: `${k < 7 ? short(d) : weekday(d)} · in ${k} day${k === 1 ? "" : "s"}`, day: d };
}

const TONE = {
  soon: { panel: "from-primary/15 to-primary/[0.03]", head: "bg-primary text-primary-foreground", kick: "text-primary" },
  today: { panel: "from-primary/20 to-primary/[0.04]", head: "bg-primary text-primary-foreground", kick: "text-primary" },
  late: { panel: "from-red-500/15 to-red-500/[0.03]", head: "bg-red-600 text-white", kick: "text-red-600 dark:text-red-400" },
  delivered: { panel: "from-green-500/15 to-green-500/[0.03]", head: "bg-green-600 text-white", kick: "text-green-700 dark:text-green-400" },
};

/** A calendar tile and the day in large type. */
export function EtaHero({ p, compact = false }: { p: Pkg; compact?: boolean }) {
  const e = etaInfo(p);
  if (!e) return null;
  const t = TONE[e.tone];
  return (
    <div className={cn("flex items-center gap-4 rounded-2xl bg-gradient-to-br p-3.5", t.panel, compact ? "mt-2" : "mt-3")}>
      <div aria-hidden className="bg-card w-[68px] shrink-0 overflow-hidden rounded-xl text-center shadow-[0_1px_3px_rgba(0,0,0,.12),0_4px_14px_rgba(0,0,0,.08)]">
        <div className={cn("py-1 text-[11px] font-bold tracking-[0.12em]", t.head)}>{e.day.toLocaleDateString([], { month: "short" }).toUpperCase()}</div>
        <div className="pt-1 text-[32px] leading-none font-bold tabular-nums">{e.day.getDate()}</div>
        <div className="text-muted-foreground pt-1 pb-1.5 text-[11px] font-semibold tracking-[0.08em]">{e.day.toLocaleDateString([], { weekday: "short" }).toUpperCase()}</div>
      </div>
      <div className="min-w-0">
        <div className={cn("flex items-center gap-1.5 text-xs font-bold tracking-[0.14em] uppercase", t.kick)}>
          {e.live && (
            <span className="relative flex size-2">
              <span className="absolute inline-flex size-full animate-ping rounded-full bg-current opacity-60 motion-reduce:hidden" />
              <span className="relative inline-flex size-2 rounded-full bg-current" />
            </span>
          )}
          {e.kicker}
        </div>
        <div className={cn("truncate leading-tight font-bold tracking-tight", compact ? "text-3xl" : "text-4xl")}>{e.big}</div>
        <div className="text-muted-foreground truncate text-sm">{e.low}</div>
      </div>
    </div>
  );
}

export const arrivingToday = (p: Pkg) => p.status === "out_for_delivery" || (p.status !== "delivered" && !!p.eta && dayText(p.eta) === "today");

export function PackagesShell({ active }: { active: boolean }) {
  const [state, setState] = useState<State | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [adding, setAdding] = useState(false);
  const [renaming, setRenaming] = useState<Pkg | null>(null);
  const [open, setOpen] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      setState(await packagesCall<State>("list"));
      setError("");
    } catch (e) {
      setError(errText(e));
    }
  }, []);
  useEffect(() => { if (active) void load(); }, [active, load]);
  useEffect(() => {
    if (!active) return;
    const t = setInterval(() => void load(), 120000);
    return () => clearInterval(t);
  }, [active, load]);

  async function act(op: string, body: unknown, done?: string) {
    try {
      setState(await packagesCall<State>(op, body));
      if (done) toast(done);
    } catch (e) {
      toast.error(errText(e));
    }
  }
  async function scan() {
    setBusy(true);
    try {
      const s = await packagesCall<State>("scan", {});
      setState(s);
      toast(s.added ? `${s.added} new package${s.added === 1 ? "" : "s"} found` : "No new packages in recent mail");
    } catch (e) {
      toast.error(errText(e));
    } finally {
      setBusy(false);
    }
  }

  const all = state?.packages ?? [];
  const live = all.filter((p) => !p.archived);
  const today = live.filter(arrivingToday);
  const onWay = live.filter((p) => !arrivingToday(p) && p.status !== "delivered");
  const delivered = live.filter((p) => p.status === "delivered");
  const archived = all.filter((p) => p.archived);
  const byEta = (a: Pkg, b: Pkg) => (a.eta ?? 9e15) - (b.eta ?? 9e15);

  function Card({ p }: { p: Pkg }) {
    const step = p.status === "exception" ? 1 : STEPS.indexOf(p.status);
    const [label, bg, fg] = BADGE[p.carrier] ?? ["?", "#5f6368", "#fff"];
    const line = etaInfo(p) ? "" : p.status === "exception" ? "There's a delay" : "";
    return (
      <div className={cn("bg-card border-border rounded-2xl border p-4", p.archived && "opacity-70")}>
        <div className="flex items-start gap-3">
          <div className="flex size-11 shrink-0 items-center justify-center rounded-xl text-[11px] font-bold" style={{ background: bg, color: fg }}>{label}</div>
          <div className="min-w-0 flex-1">
            <div className="truncate font-medium" title={p.title}>{p.title || "Package"}</div>
            <div className="text-muted-foreground truncate text-xs">{[[p.store, p.carrierName].filter(Boolean).join(" · "), line].filter(Boolean).join(" — ")}</div>
          </div>
          <span className={cn("bg-muted shrink-0 rounded-full px-2.5 py-0.5 text-xs font-semibold", STATUS_COLOR[p.status])}>{p.statusText}</span>
        </div>
        <EtaHero p={p} />
        <div className="mt-3 flex gap-1">
          {STEPS.map((s, i) => (
            <span key={s} className={cn("h-1.5 flex-1 rounded-full", i <= step ? (p.status === "delivered" ? "bg-green-600" : p.status === "exception" ? "bg-red-600" : "bg-primary") : "bg-muted")} />
          ))}
        </div>
        <div className="text-muted-foreground mt-1 flex justify-between text-[10px]">{STEP_TEXT.map((t) => <span key={t}>{t}</span>)}</div>
        <div className="mt-2 flex flex-wrap items-center gap-1">
          <span className="text-muted-foreground font-mono text-xs select-all">{p.number}</span>
          <span className="flex-1" />
          {p.events.length > 0 && <Button variant="ghost" size="sm" onClick={() => setOpen(open === p.id ? null : p.id)}><History className="size-4" />History</Button>}
          <Button variant="ghost" size="icon" title="Rename" aria-label="Rename" onClick={() => setRenaming(p)}><Pencil className="size-4" /></Button>
          <Button variant="ghost" size="icon" title={p.archived ? "Unarchive" : "Archive"} aria-label={p.archived ? "Unarchive" : "Archive"} onClick={() => void act("update", { id: p.id, archived: !p.archived })}>
            {p.archived ? <ArchiveRestore className="size-4" /> : <Archive className="size-4" />}
          </Button>
          <Button variant="ghost" size="icon" title="Stop tracking" aria-label="Stop tracking" onClick={() => void act("delete", { id: p.id }, "Stopped tracking it")}><Trash2 className="size-4" /></Button>
          {p.url && <Button size="sm" variant="outline" className="rounded-full" onClick={() => openExternal(p.url)}><ExternalLink className="size-4" />Track</Button>}
        </div>
        {open === p.id && (
          <ul className="border-border text-muted-foreground mt-3 space-y-1 border-l-2 pl-3 text-xs">
            {[...p.events].reverse().map((e, i) => (
              <li key={i}>{new Date(e.at).toLocaleString([], { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })} — {e.text}</li>
            ))}
          </ul>
        )}
      </div>
    );
  }

  function Section({ title, list }: { title: string; list: Pkg[] }) {
    if (!list.length) return null;
    return (
      <section>
        <h2 className="text-muted-foreground mb-2 text-xs font-semibold tracking-wide uppercase">{title}</h2>
        <div className="flex flex-col gap-2.5">{list.map((p) => <Card key={p.id} p={p} />)}</div>
      </section>
    );
  }

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="titlebar border-border flex shrink-0 items-center gap-3 border-b px-5 py-2">
        <Package className="text-muted-foreground size-4" />
        <span className="text-sm font-medium">Packages</span>
        <div className="flex-1" />
        <Button variant="outline" size="sm" className="rounded-full" disabled={busy} onClick={() => void scan()} title="Look through recent mail for shipping emails">
          {busy ? <Loader2 className="size-4 animate-spin" /> : <RefreshCw className="size-4" />}Refresh
        </Button>
        <Button size="sm" className="rounded-full" onClick={() => setAdding(true)}><Plus className="size-4" />Add</Button>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto flex max-w-3xl flex-col gap-6 px-6 py-6">
          {error && <p className="text-destructive text-center text-sm">{error}</p>}
          {!state && !error && (
            <div className="text-muted-foreground flex flex-col items-center gap-2 py-16 text-sm"><Loader2 className="size-5 animate-spin" />Looking through your mail for packages…</div>
          )}
          {state && all.length === 0 && (
            <div className="text-muted-foreground flex flex-col items-center gap-2 py-16 text-center text-sm">
              <Package className="size-12" />
              <p className="text-foreground font-medium">No packages yet</p>
              <p>Shipping emails show up here by themselves as they arrive. You can also add a tracking number.</p>
            </div>
          )}
          {state && all.length > 0 && (
            <>
              <div className="grid grid-cols-3 gap-3">
                {[["Arriving today", today.length], ["On the way", onWay.length], ["Delivered", delivered.length]].map(([l, n]) => (
                  <div key={l as string} className="bg-card border-border rounded-2xl border px-4 py-3">
                    <div className="text-2xl font-semibold">{n}</div>
                    <div className="text-muted-foreground text-xs">{l}</div>
                  </div>
                ))}
              </div>
              <Section title="Arriving today" list={today.sort(byEta)} />
              <Section title="On the way" list={onWay.sort(byEta)} />
              <Section title="Delivered" list={delivered.sort((a, b) => (b.deliveredAt ?? b.updated) - (a.deliveredAt ?? a.updated))} />
              {archived.length > 0 && (
                <details>
                  <summary className="text-muted-foreground cursor-pointer text-xs font-semibold tracking-wide uppercase">Archived ({archived.length})</summary>
                  <div className="mt-2 flex flex-col gap-2.5">{archived.map((p) => <Card key={p.id} p={p} />)}</div>
                </details>
              )}
            </>
          )}
        </div>
      </div>

      {adding && <AddDialog onClose={() => setAdding(false)} onAdd={async (number, title) => { await act("add", { number, title }, "Tracking it"); setAdding(false); }} />}
      {renaming && <RenameDialog pkg={renaming} onClose={() => setRenaming(null)} onSave={async (title) => { await act("update", { id: renaming.id, title }); setRenaming(null); }} />}
    </div>
  );
}

function AddDialog({ onClose, onAdd }: { onClose: () => void; onAdd: (number: string, title: string) => Promise<void> }) {
  const [number, setNumber] = useState("");
  const [title, setTitle] = useState("");
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader><DialogTitle>Track a package</DialogTitle></DialogHeader>
        <div className="flex flex-col gap-3">
          <label className="flex flex-col gap-1.5 text-xs font-medium text-muted-foreground">Tracking number<Input autoFocus value={number} onChange={(e) => setNumber(e.target.value)} placeholder="1Z…, 9400…, TBA…" /></label>
          <label className="flex flex-col gap-1.5 text-xs font-medium text-muted-foreground">Name (optional)<Input value={title} onChange={(e) => setTitle(e.target.value)} placeholder="New headphones" /></label>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>Cancel</Button>
          <Button disabled={!number.trim()} onClick={() => void onAdd(number.trim(), title.trim())}>Track</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function RenameDialog({ pkg, onClose, onSave }: { pkg: Pkg; onClose: () => void; onSave: (title: string) => Promise<void> }) {
  const [title, setTitle] = useState(pkg.title);
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader><DialogTitle>Name this package</DialogTitle></DialogHeader>
        <Input autoFocus value={title} onChange={(e) => setTitle(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter" && title.trim()) void onSave(title.trim()); }} />
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>Cancel</Button>
          <Button disabled={!title.trim()} onClick={() => void onSave(title.trim())}>Save</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
