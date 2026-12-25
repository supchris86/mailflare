"use client";

// Post for Windows: Mailflare's Booking, natively. Your booking pages (what people can book, when you're available,
// the confirmation they get) and the bookings people made, with cancel. New bookings also show as Windows
// notifications (rust-core/src/app/booking_api.rs).

import { useCallback, useEffect, useMemo, useState } from "react";
import {
  CalendarCheck, Clock3, Copy, ExternalLink, Loader2, Mail, MapPin, Pencil, Plus, RefreshCw, Trash2, Users, X,
} from "lucide-react";
import { toast } from "sonner";

import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { send } from "@/lib/app-bus";
import { openExternal } from "@/lib/external";
import { native } from "@/lib/mailflare";
import { cn } from "@/lib/utils";

interface Range { startTime: string; endTime: string }
interface RawEvent {
  id: string; name: string; slug: string; description: string; color: string; hostIds: string; durationMinutes: number; location: string;
  weekdays: string; startTime: string; endTime: string; timeRanges: string; timeZone: string; enabled: boolean;
  confirmationSubject?: string; confirmationBody?: string;
}
interface Form {
  name: string; slug: string; description: string; color: string; hostIds: string[]; durationMinutes: number; location: string;
  weekdays: number[]; timeRanges: Range[]; timeZone: string; enabled: boolean; confirmationSubject: string; confirmationBody: string;
}
interface Booking { id: string; eventName: string; startsAt: string; endsAt: string; guestName: string; guestEmail: string; otherGuests: string[]; notes: string; status: string }

const DAY3 = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const DAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const COLORS = ["#4285f4", "#0b8043", "#8e24aa", "#e67c73", "#f4511e", "#f6bf26", "#039be5", "#616161"];
const DURATIONS = [15, 20, 30, 45, 60, 90, 120];
const HERE = (() => { try { return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC"; } catch { return "UTC"; } })();
const DEFAULT_SUBJECT = "Confirmed: {eventName} with {hostName}";
const errText = (e: unknown) => String(e instanceof Error ? e.message : e).replace(/^\d+\s*/, "");
const parse = <T,>(raw: string, fallback: T): T => { try { const v = JSON.parse(raw); return (v ?? fallback) as T; } catch { return fallback; } };
const call = <T,>(method: string, path: string, body?: unknown) => native<T>("BookingCall", method, path, body === undefined ? "" : JSON.stringify(body));

function toForm(e: RawEvent): Form {
  const ranges = parse<Range[]>(e.timeRanges, []);
  return {
    name: e.name, slug: e.slug, description: e.description ?? "", color: e.color || COLORS[0], hostIds: parse<string[]>(e.hostIds, []),
    durationMinutes: e.durationMinutes, location: e.location ?? "", weekdays: parse<number[]>(e.weekdays, []),
    timeRanges: ranges.length ? ranges : [{ startTime: e.startTime, endTime: e.endTime }], timeZone: e.timeZone || HERE, enabled: e.enabled,
    confirmationSubject: e.confirmationSubject ?? "", confirmationBody: e.confirmationBody ?? "",
  };
}
function payload(f: Form) {
  const ranges = [...f.timeRanges].sort((a, b) => a.startTime.localeCompare(b.startTime));
  return { ...f, timeRanges: ranges, startTime: ranges[0]?.startTime, endTime: ranges[0]?.endTime, weekdays: [...f.weekdays].sort() };
}
const t12 = (hhmm: string) => { const [h, m] = hhmm.split(":").map(Number); return `${h % 12 || 12}:${String(m).padStart(2, "0")} ${h < 12 ? "AM" : "PM"}`; };
function daysText(d: number[]) {
  const s = [...d].sort().join();
  if (s === "0,1,2,3,4,5,6") return "Every day";
  if (s === "1,2,3,4,5") return "Weekdays";
  if (s === "0,6") return "Weekends";
  return [...d].sort().map((x) => DAY3[x]).join(", ");
}
const slugify = (s: string) => s.toLowerCase().normalize("NFKD").replace(/[^\w\s-]/g, "").trim().replace(/[\s_]+/g, "-").replace(/-+/g, "-").slice(0, 60);
const TIMES = Array.from({ length: 96 }, (_, i) => `${String(Math.floor(i / 4)).padStart(2, "0")}:${String((i % 4) * 15).padStart(2, "0")}`);

export function BookingShell({ active, origin }: { active: boolean; origin: string }) {
  const [tab, setTab] = useState<"pages" | "bookings">("bookings");
  const [events, setEvents] = useState<RawEvent[] | null>(null);
  const [username, setUsername] = useState("");
  const [bookings, setBookings] = useState<Booking[] | null>(null);
  const [error, setError] = useState("");
  const [editing, setEditing] = useState<{ id: string | null; form: Form } | null>(null);
  const [delEvent, setDelEvent] = useState<RawEvent | null>(null);
  const [cancel, setCancel] = useState<Booking | null>(null);
  const [showPast, setShowPast] = useState(false);

  const load = useCallback(async () => {
    try {
      const [e, b] = await Promise.all([
        call<{ events?: RawEvent[]; username?: string }>("GET", "/api/booking"),
        call<{ bookings?: Booking[] }>("GET", "/api/booking/bookings"),
      ]);
      setEvents((e?.events ?? []).filter((x) => !(x as { isTemplate?: boolean }).isTemplate));
      setUsername(e?.username ?? "");
      setBookings(b?.bookings ?? []);
      setError("");
    } catch (err) {
      setError(errText(err));
      setEvents((x) => x ?? []);
      setBookings((x) => x ?? []);
    }
  }, []);
  useEffect(() => { if (active) void load(); }, [active, load]);

  const base = origin.replace(/\/+$/, "");
  const pageLink = username ? `${base}/c/${username}` : "";
  const linkOf = (e: RawEvent) => (username ? `${base}/c/${username}/${e.slug}` : "");
  const copy = (text: string) => void navigator.clipboard.writeText(text).then(() => toast.success("Link copied"), () => toast.error("Couldn't copy the link."));

  async function save(id: string | null, form: Form) {
    try {
      if (id) await call("PATCH", `/api/booking/${encodeURIComponent(id)}`, payload(form));
      else await call("POST", "/api/booking", payload(form));
      toast.success(id ? "Booking page saved" : "Booking page created");
      setEditing(null);
      void load();
    } catch (e) {
      toast.error(errText(e));
    }
  }
  async function toggle(e: RawEvent, on: boolean) {
    setEvents((list) => (list ?? []).map((x) => (x.id === e.id ? { ...x, enabled: on } : x)));
    try {
      await call("PATCH", `/api/booking/${encodeURIComponent(e.id)}`, payload({ ...toForm(e), enabled: on }));
    } catch (err) {
      toast.error(errText(err));
      void load();
    }
  }
  async function removeEvent(e: RawEvent) {
    try {
      await call("DELETE", `/api/booking/${encodeURIComponent(e.id)}`);
      toast("Booking page deleted");
      void load();
    } catch (err) { toast.error(errText(err)); }
  }
  async function cancelBooking(b: Booking) {
    try {
      await call("DELETE", `/api/booking/bookings?id=${encodeURIComponent(b.id)}`);
      toast("Booking cancelled. The time is free again.");
      void load();
    } catch (err) { toast.error(errText(err)); }
  }
  function emailGuest(b: Booking) {
    send("navigate", { module: "mail" });
    send("compose", { to: b.guestEmail, subject: `${b.eventName}` });
  }

  const now = Date.now();
  const upcoming = useMemo(() => (bookings ?? []).filter((b) => new Date(b.endsAt).getTime() >= now).sort((a, b) => a.startsAt.localeCompare(b.startsAt)), [bookings, now]);
  const past = useMemo(() => (bookings ?? []).filter((b) => new Date(b.endsAt).getTime() < now).sort((a, b) => b.startsAt.localeCompare(a.startsAt)), [bookings, now]);
  const shown = showPast ? past : upcoming;
  const groups = useMemo(() => {
    const out: { day: string; list: Booking[] }[] = [];
    for (const b of shown) {
      const d = new Date(b.startsAt);
      const today = new Date();
      const tomorrow = new Date(today.getFullYear(), today.getMonth(), today.getDate() + 1);
      const day = d.toDateString() === today.toDateString() ? "Today" : d.toDateString() === tomorrow.toDateString() ? "Tomorrow" : d.toLocaleDateString([], { weekday: "long", month: "long", day: "numeric", year: d.getFullYear() === today.getFullYear() ? undefined : "numeric" });
      const g = out[out.length - 1];
      if (g && g.day === day) g.list.push(b); else out.push({ day, list: [b] });
    }
    return out;
  }, [shown]);

  const newForm = (): Form => ({ name: "", slug: "", description: "", color: COLORS[0], hostIds: [], durationMinutes: 30, location: "", weekdays: [1, 2, 3, 4, 5], timeRanges: [{ startTime: "09:00", endTime: "17:00" }], timeZone: HERE, enabled: true, confirmationSubject: "", confirmationBody: "" });

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="titlebar border-border flex shrink-0 items-center gap-3 border-b px-5 py-2">
        <CalendarCheck className="text-muted-foreground size-4" />
        <span className="text-sm font-medium">Booking</span>
        <nav className="bg-muted mx-auto flex rounded-full p-1">
          {([["bookings", "Bookings"], ["pages", "Booking pages"]] as const).map(([id, label]) => (
            <button key={id} type="button" onClick={() => setTab(id)}
              className={cn("rounded-full px-4 py-1.5 text-sm", tab === id ? "bg-background font-medium shadow-sm" : "text-muted-foreground hover:text-foreground")}>
              {label}{id === "bookings" && upcoming.length > 0 && <span className="text-primary ml-1.5 text-xs">{upcoming.length}</span>}
            </button>
          ))}
        </nav>
        <Button variant="ghost" size="icon" aria-label="Refresh" title="Refresh" onClick={() => void load()}><RefreshCw className="size-4" /></Button>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto flex max-w-3xl flex-col gap-5 px-6 py-6">
          {pageLink && (
            <div className="bg-card border-border flex items-center gap-3 rounded-2xl border px-4 py-3 text-sm">
              <span className="text-muted-foreground shrink-0">Your booking page</span>
              <span className="min-w-0 flex-1 truncate font-medium">{pageLink.replace(/^https:\/\//, "")}</span>
              <Button variant="ghost" size="icon" title="Copy link" aria-label="Copy link" onClick={() => copy(pageLink)}><Copy className="size-4" /></Button>
              <Button variant="ghost" size="icon" title="Open in browser" aria-label="Open in browser" onClick={() => openExternal(pageLink)}><ExternalLink className="size-4" /></Button>
            </div>
          )}
          {error && <p className="text-destructive text-center text-sm">{error}</p>}
          {(events === null || bookings === null) && !error && <div className="flex justify-center py-10"><Loader2 className="text-muted-foreground size-5 animate-spin" /></div>}

          {tab === "bookings" && bookings && (
            <>
              <div className="flex items-center justify-between">
                <h2 className="text-lg font-semibold">{showPast ? "Past bookings" : "Upcoming bookings"}</h2>
                <Button variant="ghost" size="sm" onClick={() => setShowPast(!showPast)}>{showPast ? "Show upcoming" : `Show past (${past.length})`}</Button>
              </div>
              {groups.length === 0 ? (
                <div className="text-muted-foreground flex flex-col items-center gap-2 py-14 text-center text-sm">
                  <CalendarCheck className="size-10" />
                  {showPast ? "No past bookings." : "No upcoming bookings. Share your booking page so people can pick a time."}
                </div>
              ) : groups.map((g) => (
                <section key={g.day}>
                  <div className="text-muted-foreground mb-1.5 text-xs font-medium tracking-wide uppercase">{g.day}</div>
                  <div className="bg-card border-border divide-border divide-y overflow-hidden rounded-2xl border">
                    {g.list.map((b) => {
                      const s = new Date(b.startsAt), e = new Date(b.endsAt);
                      const off = b.status === "cancelled";
                      return (
                        <div key={b.id} className={cn("flex items-start gap-4 px-4 py-3", off && "opacity-50")}>
                          <div className="w-20 shrink-0 pt-0.5 text-sm tabular-nums">
                            <div className="font-medium">{s.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}</div>
                            <div className="text-muted-foreground text-xs">{e.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}</div>
                          </div>
                          <div className="min-w-0 flex-1">
                            <div className="flex items-center gap-2 text-sm font-medium">
                              {b.guestName}{off && <span className="rounded bg-red-500/15 px-1.5 text-[10px] font-semibold text-red-600 uppercase">Cancelled</span>}
                            </div>
                            <div className="text-muted-foreground text-xs">{b.eventName} · {b.guestEmail}</div>
                            {b.otherGuests.length > 0 && <div className="text-muted-foreground mt-0.5 flex items-center gap-1 text-xs"><Users className="size-3" />{b.otherGuests.join(", ")}</div>}
                            {b.notes && <p className="bg-muted mt-1.5 rounded-lg px-2.5 py-1.5 text-xs whitespace-pre-wrap">{b.notes}</p>}
                          </div>
                          <Button variant="ghost" size="icon" title={`Email ${b.guestName}`} aria-label="Email guest" onClick={() => emailGuest(b)}><Mail className="size-4" /></Button>
                          {!off && !showPast && <Button variant="ghost" size="icon" title="Cancel booking" aria-label="Cancel booking" onClick={() => setCancel(b)}><X className="size-4" /></Button>}
                        </div>
                      );
                    })}
                  </div>
                </section>
              ))}
            </>
          )}

          {tab === "pages" && events && (
            <>
              <div className="flex items-center justify-between">
                <h2 className="text-lg font-semibold">Booking pages</h2>
                <Button size="sm" className="rounded-full" onClick={() => setEditing({ id: null, form: newForm() })}><Plus className="size-4" />New booking page</Button>
              </div>
              {events.length === 0 ? (
                <p className="text-muted-foreground py-10 text-center text-sm">No booking pages yet. Make one for each kind of meeting people can book with you.</p>
              ) : (
                <div className="flex flex-col gap-3">
                  {events.map((e) => {
                    const f = toForm(e);
                    return (
                      <div key={e.id} className={cn("bg-card border-border flex items-center gap-4 rounded-2xl border p-4", !e.enabled && "opacity-60")}>
                        <span className="h-12 w-1.5 shrink-0 rounded-full" style={{ background: f.color }} />
                        <div className="min-w-0 flex-1">
                          <div className="truncate font-medium">{e.name}</div>
                          <div className="text-muted-foreground mt-0.5 flex flex-wrap gap-x-3 text-xs">
                            <span className="flex items-center gap-1"><Clock3 className="size-3" />{e.durationMinutes} min</span>
                            {e.location && <span className="flex items-center gap-1"><MapPin className="size-3" />{e.location}</span>}
                            <span>{daysText(f.weekdays)}, {f.timeRanges.map((r) => `${t12(r.startTime)}–${t12(r.endTime)}`).join(", ")}</span>
                          </div>
                        </div>
                        <Switch checked={e.enabled} onCheckedChange={(v) => void toggle(e, v)} aria-label={e.enabled ? "Bookable" : "Off"} title={e.enabled ? "People can book this" : "Off"} />
                        {linkOf(e) && <Button variant="ghost" size="icon" title="Copy link" aria-label="Copy link" onClick={() => copy(linkOf(e))}><Copy className="size-4" /></Button>}
                        <Button variant="ghost" size="icon" title="Edit" aria-label="Edit" onClick={() => setEditing({ id: e.id, form: f })}><Pencil className="size-4" /></Button>
                        <Button variant="ghost" size="icon" title="Delete" aria-label="Delete" onClick={() => setDelEvent(e)}><Trash2 className="size-4" /></Button>
                      </div>
                    );
                  })}
                </div>
              )}
            </>
          )}
        </div>
      </div>

      {editing && <EventEditor initial={editing.form} isNew={!editing.id} onClose={() => setEditing(null)} onSave={(f) => save(editing.id, f)} />}

      <AlertDialog open={!!delEvent} onOpenChange={(o) => !o && setDelEvent(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete “{delEvent?.name}”?</AlertDialogTitle>
            <AlertDialogDescription>Its link stops working. Bookings already made stay on your calendar.</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Keep</AlertDialogCancel>
            <AlertDialogAction onClick={() => { if (delEvent) void removeEvent(delEvent); setDelEvent(null); }}>Delete</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
      <AlertDialog open={!!cancel} onOpenChange={(o) => !o && setCancel(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Cancel {cancel?.guestName}'s booking?</AlertDialogTitle>
            <AlertDialogDescription>The time becomes free again and the event comes off your calendar. Mailflare doesn't email the guest about it, so you may want to let them know.</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Keep booking</AlertDialogCancel>
            <AlertDialogAction onClick={() => { if (cancel) void cancelBooking(cancel); setCancel(null); }}>Cancel booking</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}

function Field({ label, hint, children }: { label: string; hint?: string; children: React.ReactNode }) {
  return (
    <label className="flex flex-col gap-1.5">
      <span className="text-muted-foreground text-xs font-medium">{label}</span>
      {children}
      {hint && <span className="text-muted-foreground text-[11px]">{hint}</span>}
    </label>
  );
}

function EventEditor({ initial, isNew, onClose, onSave }: { initial: Form; isNew: boolean; onClose: () => void; onSave: (f: Form) => Promise<void> }) {
  const [f, setF] = useState<Form>(initial);
  const [slugTouched, setSlugTouched] = useState(!isNew);
  const [busy, setBusy] = useState(false);
  const zones = useMemo(() => { try { return (Intl as unknown as { supportedValuesOf: (k: string) => string[] }).supportedValuesOf("timeZone"); } catch { return [HERE]; } }, []);
  const set = (patch: Partial<Form>) => setF((x) => ({ ...x, ...patch }));
  const rangesOk = f.timeRanges.every((r) => r.endTime > r.startTime);
  const valid = f.name.trim() && f.slug && f.weekdays.length > 0 && f.timeRanges.length > 0 && rangesOk;

  return (
    <Dialog open onOpenChange={(o) => !o && !busy && onClose()}>
      <DialogContent className="flex max-h-[calc(100vh-6rem)] flex-col gap-0 p-0 sm:max-w-xl">
        <DialogHeader className="border-border border-b px-5 py-4"><DialogTitle>{isNew ? "New booking page" : "Edit booking page"}</DialogTitle></DialogHeader>
        <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto px-5 py-4">
          <Field label="Name"><Input autoFocus value={f.name} maxLength={120} placeholder="30-minute meeting" onChange={(e) => set({ name: e.target.value, ...(slugTouched ? {} : { slug: slugify(e.target.value) }) })} /></Field>
          <Field label="Link" hint="The end of the address people open to book this.">
            <Input value={f.slug} maxLength={60} onChange={(e) => { setSlugTouched(true); set({ slug: slugify(e.target.value) }); }} />
          </Field>
          <Field label="Description"><Textarea value={f.description} maxLength={2000} rows={3} onChange={(e) => set({ description: e.target.value })} /></Field>
          <div className="grid grid-cols-2 gap-3">
            <Field label="Length">
              <Select value={String(f.durationMinutes)} onValueChange={(v) => set({ durationMinutes: Number(v) })}>
                <SelectTrigger className="w-full"><SelectValue /></SelectTrigger>
                <SelectContent>{[...new Set([...DURATIONS, f.durationMinutes])].sort((a, b) => a - b).map((d) => <SelectItem key={d} value={String(d)}>{d < 60 ? `${d} minutes` : d % 60 ? `${Math.floor(d / 60)} hr ${d % 60} min` : `${d / 60} hour${d > 60 ? "s" : ""}`}</SelectItem>)}</SelectContent>
              </Select>
            </Field>
            <Field label="Color">
              <div className="flex h-9 items-center gap-1.5">
                {COLORS.map((c) => <button key={c} type="button" aria-label={c} onClick={() => set({ color: c })} className={cn("size-6 rounded-full ring-offset-2 ring-offset-background", f.color === c && "ring-2 ring-foreground")} style={{ background: c }} />)}
              </div>
            </Field>
          </div>
          <Field label="Location" hint="An address, a phone number, or a video call link."><Input value={f.location} maxLength={240} onChange={(e) => set({ location: e.target.value })} /></Field>
          <Field label="Available on">
            <div className="flex gap-1.5">
              {DAY3.map((d, i) => {
                const on = f.weekdays.includes(i);
                return <button key={d} type="button" aria-pressed={on} aria-label={DAYS[i]} onClick={() => set({ weekdays: on ? f.weekdays.filter((x) => x !== i) : [...f.weekdays, i] })}
                  className={cn("size-9 rounded-full border text-sm font-medium", on ? "bg-primary text-primary-foreground border-primary" : "border-border hover:bg-accent")}>{d[0]}</button>;
              })}
            </div>
          </Field>
          <Field label="Hours" hint={rangesOk ? undefined : "Each end time must be after its start time."}>
            <div className="flex flex-col gap-2">
              {f.timeRanges.map((r, i) => (
                <div key={i} className="flex items-center gap-2">
                  <TimeSelect value={r.startTime} onChange={(v) => set({ timeRanges: f.timeRanges.map((x, j) => (j === i ? { ...x, startTime: v } : x)) })} />
                  <span className="text-muted-foreground text-sm">to</span>
                  <TimeSelect value={r.endTime} onChange={(v) => set({ timeRanges: f.timeRanges.map((x, j) => (j === i ? { ...x, endTime: v } : x)) })} />
                  {f.timeRanges.length > 1 && <Button variant="ghost" size="icon" aria-label="Remove hours" onClick={() => set({ timeRanges: f.timeRanges.filter((_, j) => j !== i) })}><X className="size-4" /></Button>}
                </div>
              ))}
              {f.timeRanges.length < 12 && <Button variant="outline" size="sm" className="self-start" onClick={() => set({ timeRanges: [...f.timeRanges, { startTime: "13:00", endTime: "17:00" }] })}><Plus className="size-4" />Add hours</Button>}
            </div>
          </Field>
          <Field label="Time zone">
            <Select value={f.timeZone} onValueChange={(v) => set({ timeZone: v })}>
              <SelectTrigger className="w-full"><SelectValue /></SelectTrigger>
              <SelectContent className="max-h-72">{(zones.includes(f.timeZone) ? zones : [f.timeZone, ...zones]).map((z) => <SelectItem key={z} value={z}>{z.replace(/_/g, " ")}</SelectItem>)}</SelectContent>
            </Select>
          </Field>
          <div className="flex items-center justify-between rounded-xl border px-3 py-2.5 text-sm"><span>People can book this</span><Switch checked={f.enabled} onCheckedChange={(v) => set({ enabled: v })} /></div>
          <details className="rounded-xl border px-3 py-2.5 text-sm">
            <summary className="cursor-pointer font-medium">Confirmation email</summary>
            <div className="mt-3 flex flex-col gap-3">
              <Field label="Subject" hint="Leave empty for Mailflare's standard confirmation."><Input value={f.confirmationSubject} maxLength={200} placeholder={DEFAULT_SUBJECT} onChange={(e) => set({ confirmationSubject: e.target.value })} /></Field>
              <Field label="Message" hint="You can use {guestName}, {eventName}, {hostName}, {when}, {location} and {notes}."><Textarea value={f.confirmationBody} maxLength={5000} rows={6} onChange={(e) => set({ confirmationBody: e.target.value })} /></Field>
            </div>
          </details>
        </div>
        <DialogFooter className="border-border border-t px-5 py-3">
          <Button variant="outline" onClick={onClose} disabled={busy}>Cancel</Button>
          <Button disabled={!valid || busy} onClick={async () => { setBusy(true); try { await onSave(f); } finally { setBusy(false); } }}>
            {busy && <Loader2 className="size-4 animate-spin" />}{isNew ? "Create" : "Save"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function TimeSelect({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  return (
    <Select value={value} onValueChange={onChange}>
      <SelectTrigger className="w-32"><SelectValue /></SelectTrigger>
      <SelectContent className="max-h-64">{TIMES.map((t) => <SelectItem key={t} value={t}>{t12(t)}</SelectItem>)}</SelectContent>
    </Select>
  );
}
