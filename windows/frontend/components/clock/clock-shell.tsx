"use client";

// Post for Windows: Mailflare's Clock, natively. Same clock as the web Clock, Post Clock on Android and Clock for
// Pebble (World Clock, Alarm, Bedtime, Stopwatch, Timer); it rings on this PC as a Windows alarm notification with
// Snooze and Stop (rust-core/src/app/clock_api.rs), and Stop or Snooze anywhere quiets it everywhere.

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AlarmClock, BedDouble, Bell, Flag, Globe, Hourglass, Loader2, Moon, Pause, Play, Plus, RotateCcw, Search, Sun, Timer, Trash2, X,
} from "lucide-react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { onEvent } from "@/lib/api";
import { native } from "@/lib/mailflare";
import { cn } from "@/lib/utils";

// ── The clock as Mailflare keeps it ──

interface Alarm { id: string; h: number; m: number; label: string; repeat: number[]; sound: string; snooze: boolean; enabled: boolean; snoozeUntil?: number | null; lastFired?: number | null }
interface City { id: string; tz: string; name: string }
interface TimerS { duration: number; sound: string; state: "idle" | "running" | "paused"; endsAt: number | null; remaining: number | null; firedAt?: number | null }
interface Stopwatch { running: boolean; startedAt: number | null; elapsed: number; laps: number[] }
interface HM { h: number; m: number }
interface Bedtime { setup: boolean; enabled: boolean; bed: HM; wake: HM; days: number[]; reminder: number; sound: string; volume: number; history: { bed: number; wake: number }[]; snoozeUntil?: number | null; lastWake?: number | null }
interface ClockState { rev: number; tz: string; cities: City[]; alarms: Alarm[]; timer: TimerS; stopwatch: Stopwatch; bedtime: Bedtime; ringing: { key: string; kind: string; label: string; at: number }[] }
interface Answer { state?: ClockState; now?: number; _status?: number }

const TABS = [
  { id: "world", label: "World Clock", icon: Globe },
  { id: "alarm", label: "Alarm", icon: AlarmClock },
  { id: "bedtime", label: "Bedtime", icon: BedDouble },
  { id: "stopwatch", label: "Stopwatch", icon: Timer },
  { id: "timer", label: "Timer", icon: Hourglass },
] as const;
type Tab = (typeof TABS)[number]["id"];

const DAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const DAY3 = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const SOUNDS = ["Radar", "Apex", "Beacon", "Bulletin", "By the Seaside", "Chimes", "Circuit", "Constellation", "Cosmic", "Crystals", "Hillside", "Illuminate", "Night Owl", "Opening", "Playtime", "Presto", "Radiance", "Reflection", "Ripples", "Sencha", "Signal", "Silk", "Slow Rise", "Stargaze", "Summit", "Twinkle", "Uplift", "Waves"];
const BED_SOUNDS = ["Early Riser", "Droplets", "Birdsong", "Daybreak", "Dawn", "Morning", "Sunny Day", "Wake Up", "Gentle"];
const HERE = (() => { try { return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC"; } catch { return "UTC"; } })();
const uid = () => Array.from(crypto.getRandomValues(new Uint8Array(8)), (b) => b.toString(16).padStart(2, "0")).join("");
const pad = (n: number) => String(n).padStart(2, "0");

function hm12(h: number, m: number) { return { t: `${h % 12 || 12}:${pad(m)}`, ap: h < 12 ? "AM" : "PM" }; }
const fmtTime = (h: number, m: number) => { const x = hm12(h, m); return `${x.t} ${x.ap}`; };
function repeatText(days: number[], long = false) {
  const d = [...(days ?? [])].sort();
  if (!d.length) return long ? "Never" : "";
  if (d.length === 7) return long ? "Daily" : "every day";
  if (d.join() === "1,2,3,4,5") return long ? "Weekdays" : "weekdays";
  if (d.join() === "0,6") return long ? "Weekends" : "weekends";
  if (d.length === 1) return `${long ? "Every" : "every"} ${DAYS[d[0]]}`;
  return d.map((x) => DAY3[x]).join(" ");
}
function durText(ms: number) { const cs = Math.floor(ms / 10) % 100, s = Math.floor(ms / 1000) % 60, m = Math.floor(ms / 60000); return `${pad(m)}:${pad(s)}.${pad(cs)}`; }
function hmsText(sec: number) { sec = Math.max(0, Math.ceil(sec)); const h = Math.floor(sec / 3600), m = Math.floor(sec / 60) % 60, s = sec % 60; return h ? `${h}:${pad(m)}:${pad(s)}` : `${pad(m)}:${pad(s)}`; }
function tzParts(tz: string, at = new Date()) {
  const o: Record<string, string> = {};
  new Intl.DateTimeFormat("en-US", { timeZone: tz, hourCycle: "h23", year: "numeric", month: "numeric", day: "numeric", hour: "numeric", minute: "numeric", second: "numeric" })
    .formatToParts(at).forEach((p) => { o[p.type] = p.value; });
  return { y: +o.year, mo: +o.month, d: +o.day, h: +o.hour % 24, mi: +o.minute, s: +o.second };
}
function tzOffsetMin(tz: string) { const p = tzParts(tz), n = new Date(); return Math.round((Date.UTC(p.y, p.mo - 1, p.d, p.h, p.mi) - Date.UTC(n.getUTCFullYear(), n.getUTCMonth(), n.getUTCDate(), n.getUTCHours(), n.getUTCMinutes())) / 60000); }
function cityName(tz: string) { const parts = tz.split("/"); return /^(Etc|UTC|GMT)/.test(tz) ? tz.replace("Etc/", "") : parts[parts.length - 1].replace(/_/g, " "); }
function offsetWords(tz: string) {
  const here = new Date(), p = tzParts(tz);
  const days = Math.round((Date.UTC(p.y, p.mo - 1, p.d) - Date.UTC(here.getFullYear(), here.getMonth(), here.getDate())) / 86400000);
  const day = days === 0 ? "Today" : days === 1 ? "Tomorrow" : days === -1 ? "Yesterday" : `${days > 0 ? "+" : ""}${days} days`;
  const diff = (tzOffsetMin(tz) - tzOffsetMin(HERE)) / 60, n = Math.abs(diff);
  return `${day}, ${diff >= 0 ? "+" : "−"}${n % 1 ? n.toFixed(1) : n} hr${n === 1 ? "" : "s"}`;
}
function nextLocal(h: number, m: number, days: number[], after: number) {
  const d = new Date(after);
  for (let k = 0; k < 9; k++) {
    const c = new Date(d.getFullYear(), d.getMonth(), d.getDate() + k, h, m, 0, 0);
    if ((days?.length && !days.includes(c.getDay())) || c.getTime() <= after) continue;
    return c.getTime();
  }
  return Infinity;
}
function inWords(ms: number) {
  const min = Math.round(ms / 60000), h = Math.floor(min / 60), m = min % 60;
  if (min < 1) return "less than a minute";
  return [h ? `${h} hr` : "", m ? `${m} min` : ""].filter(Boolean).join(" ");
}
const sleepMinutes = (b: Bedtime) => ((b.wake.h * 60 + b.wake.m) - (b.bed.h * 60 + b.bed.m) + 1440) % 1440 || 1440;

// ── Talking to Mailflare ──

function useClock(active: boolean) {
  const [C, setC] = useState<ClockState | null>(null);
  const [error, setError] = useState("");
  const cur = useRef<ClockState | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const saving = useRef(false);
  const again = useRef(false);

  const adopt = useCallback((s?: ClockState) => {
    if (!s) return;
    const next = { ...s, alarms: s.alarms ?? [], cities: s.cities ?? [], ringing: s.ringing ?? [] };
    cur.current = next;
    setC(next);
  }, []);

  const load = useCallback(async () => {
    try {
      const a = await native<Answer>("ClockState");
      setError("");
      if (timer.current || saving.current) return;
      adopt(a.state);
      const s = cur.current;
      // A first visit: the clock gets this PC's city, as the web Clock does.
      if (s && !s.cities.length && !s.alarms.length && !s.bedtime?.setup) {
        update((c) => ({ ...c, tz: HERE, cities: [{ id: uid(), tz: HERE, name: cityName(HERE) }] }));
      }
    } catch (e) {
      setError(String(e instanceof Error ? e.message : e).replace(/^\d+\s*/, ""));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [adopt]);

  const saveNow = useCallback(async () => {
    clearTimeout(timer.current);
    timer.current = undefined;
    const s = cur.current;
    if (!s) return;
    if (saving.current) { again.current = true; return; }
    saving.current = true;
    try {
      const { rev, ringing: _r, ...rest } = s;
      void _r;
      const a = await native<Answer>("ClockSave", JSON.stringify(rest), rev);
      if (a._status === 409) toast("Updated from another device");
      adopt(a.state);
    } catch (e) {
      toast.error(String(e instanceof Error ? e.message : e).replace(/^\d+\s*/, "") || "Couldn't save the clock.");
    } finally {
      saving.current = false;
      if (again.current) { again.current = false; void saveNow(); }
    }
  }, [adopt]);

  /** Changes the clock here at once and saves it shortly (or right away). */
  const update = useCallback((fn: (c: ClockState) => ClockState, soon = false) => {
    const s = cur.current;
    if (!s) return;
    const next = fn(structuredClone(s));
    cur.current = next;
    setC(next);
    clearTimeout(timer.current);
    if (soon) timer.current = setTimeout(() => void saveNow(), 500);
    else void saveNow();
  }, [saveNow]);

  const act = useCallback(async (body: Record<string, unknown>) => {
    try {
      const a = await native<Answer>("ClockAction", JSON.stringify(body));
      adopt(a?.state);
    } catch (e) {
      toast.error(String(e instanceof Error ? e.message : e).replace(/^\d+\s*/, ""));
    }
  }, [adopt]);

  useEffect(() => { if (active) void load(); }, [active, load]);
  useEffect(() => onEvent("clock:changed", (a: Answer) => {
    if (!a?.state || timer.current || saving.current) return;
    if (a.state.rev !== cur.current?.rev || JSON.stringify(a.state.ringing) !== JSON.stringify(cur.current?.ringing)) adopt(a.state);
  }), [adopt]);
  useEffect(() => {
    if (!active) return;
    const t = setInterval(() => void load(), 30000);
    return () => clearInterval(t);
  }, [active, load]);

  return { C, error, update, act, reload: load };
}

function useTick(active: boolean, ms: number) {
  const [, set] = useState(0);
  useEffect(() => {
    if (!active) return;
    const t = setInterval(() => set((n) => n + 1), ms);
    return () => clearInterval(t);
  }, [active, ms]);
}

// ── The screen ──

export function ClockShell({ active }: { active: boolean }) {
  const { C, error, update, act, reload } = useClock(active);
  const [tab, setTab] = useState<Tab>(() => {
    try { return (localStorage.getItem("post.clockTab") as Tab) || "world"; } catch { return "world"; }
  });
  function pick(t: Tab) {
    setTab(t);
    try { localStorage.setItem("post.clockTab", t); } catch { /* ignore */ }
  }

  if (!C) {
    return (
      <div className="flex h-full flex-col">
        <div className="titlebar h-9 shrink-0" />
        <div className="text-muted-foreground flex flex-1 flex-col items-center justify-center gap-3 text-sm">
          {error ? (
            <>
              <AlarmClock className="size-10" />
              <p>{error}</p>
              <Button variant="outline" onClick={() => void reload()}>Try again</Button>
            </>
          ) : <Loader2 className="size-6 animate-spin" />}
        </div>
      </div>
    );
  }

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="titlebar border-border flex shrink-0 items-center gap-3 border-b px-5 py-2">
        <AlarmClock className="text-muted-foreground size-4" />
        <span className="text-sm font-medium">Clock</span>
        <nav className="bg-muted mx-auto flex rounded-full p-1" aria-label="Clock">
          {TABS.map((t) => (
            <button key={t.id} type="button" onClick={() => pick(t.id)} aria-current={tab === t.id ? "page" : undefined}
              className={cn("flex items-center gap-1.5 rounded-full px-3.5 py-1.5 text-sm transition-colors",
                tab === t.id ? "bg-background text-foreground font-medium shadow-sm" : "text-muted-foreground hover:text-foreground")}>
              <t.icon className="size-4" />{t.label}
            </button>
          ))}
        </nav>
        <span className="text-muted-foreground w-28 truncate text-right text-xs"><NextAlarm C={C} /></span>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto">
        {tab === "world" && <WorldTab C={C} update={update} active={active} />}
        {tab === "alarm" && <AlarmTab C={C} update={update} onBedtime={() => pick("bedtime")} />}
        {tab === "bedtime" && <BedtimeTab C={C} update={update} />}
        {tab === "stopwatch" && <StopwatchTab C={C} update={update} active={active} />}
        {tab === "timer" && <TimerTab C={C} update={update} act={act} active={active} />}
      </div>
    </div>
  );
}

type Update = (fn: (c: ClockState) => ClockState, soon?: boolean) => void;

function NextAlarm({ C }: { C: ClockState }) {
  useTick(true, 30000);
  const now = Date.now();
  let t = Infinity;
  for (const a of C.alarms) if (a.enabled) t = Math.min(t, a.snoozeUntil || nextLocal(a.h, a.m, a.repeat, now));
  if (C.bedtime?.setup && C.bedtime.enabled) t = Math.min(t, C.bedtime.snoozeUntil || nextLocal(C.bedtime.wake.h, C.bedtime.wake.m, C.bedtime.days, now));
  if (t === Infinity) return null;
  return <span title="Next alarm"><Bell className="mr-1 inline size-3" />in {inWords(t - now)}</span>;
}

// ── World Clock ──

function Face({ h, m, s, size = 200 }: { h: number; m: number; s: number; size?: number }) {
  const c = size / 2, r = c - 6;
  const hand = (deg: number, len: number, w: number, cls: string) => {
    const a = ((deg - 90) * Math.PI) / 180;
    return <line x1={c} y1={c} x2={c + len * Math.cos(a)} y2={c + len * Math.sin(a)} strokeWidth={w} strokeLinecap="round" className={cls} />;
  };
  return (
    <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} aria-hidden>
      <circle cx={c} cy={c} r={r} className="fill-card stroke-border" strokeWidth={2} />
      {Array.from({ length: 60 }, (_, i) => {
        const a = (i * 6 * Math.PI) / 180, big = i % 5 === 0;
        return <line key={i} x1={c + (r - (big ? 12 : 6)) * Math.sin(a)} y1={c - (r - (big ? 12 : 6)) * Math.cos(a)} x2={c + (r - 2) * Math.sin(a)} y2={c - (r - 2) * Math.cos(a)}
          strokeWidth={big ? 2.5 : 1} className={big ? "stroke-foreground" : "stroke-muted-foreground/50"} />;
      })}
      {hand((h % 12) * 30 + m / 2, r * 0.5, 5, "stroke-foreground")}
      {hand(m * 6 + s / 10, r * 0.75, 3.5, "stroke-foreground")}
      {hand(s * 6, r * 0.85, 1.5, "stroke-orange-500")}
      <circle cx={c} cy={c} r={4} className="fill-orange-500" />
    </svg>
  );
}

function WorldTab({ C, update, active }: { C: ClockState; update: Update; active: boolean }) {
  useTick(active, 1000);
  const [adding, setAdding] = useState(false);
  const now = new Date();
  return (
    <div className="mx-auto flex max-w-5xl flex-col gap-8 px-6 py-8">
      <div className="flex flex-wrap items-center justify-center gap-10">
        <Face h={now.getHours()} m={now.getMinutes()} s={now.getSeconds()} size={220} />
        <div>
          <div className="text-6xl font-light tabular-nums tracking-tight">{hm12(now.getHours(), now.getMinutes()).t}<span className="text-muted-foreground ml-2 text-2xl">{hm12(now.getHours(), now.getMinutes()).ap}</span></div>
          <div className="text-muted-foreground mt-2 text-lg">{now.toLocaleDateString([], { weekday: "long", month: "long", day: "numeric" })}</div>
          <div className="text-muted-foreground text-sm">{cityName(HERE)}</div>
        </div>
      </div>
      <div className="flex items-center justify-between">
        <h2 className="text-lg font-semibold">World clocks</h2>
        <Button size="sm" variant="outline" className="rounded-full" onClick={() => setAdding(true)}><Plus className="size-4" />Add city</Button>
      </div>
      {C.cities.length === 0 ? <p className="text-muted-foreground text-sm">No cities yet.</p> : (
        <div className="grid grid-cols-[repeat(auto-fill,minmax(16rem,1fr))] gap-3">
          {C.cities.map((c) => {
            const p = tzParts(c.tz), x = hm12(p.h, p.mi), night = p.h < 6 || p.h >= 19;
            return (
              <div key={c.id} className="bg-card border-border group relative flex items-center gap-4 rounded-2xl border p-4">
                <Face h={p.h} m={p.mi} s={p.s} size={64} />
                <div className="min-w-0 flex-1">
                  <div className="text-muted-foreground flex items-center gap-1 text-xs">{night ? <Moon className="size-3" /> : <Sun className="size-3" />}{offsetWords(c.tz)}</div>
                  <div className="truncate text-base font-medium">{c.name}</div>
                </div>
                <div className="text-2xl font-light tabular-nums">{x.t}<span className="text-muted-foreground ml-1 text-xs">{x.ap}</span></div>
                <button type="button" aria-label={`Remove ${c.name}`} onClick={() => update((s) => ({ ...s, cities: s.cities.filter((y) => y.id !== c.id) }))}
                  className="bg-background border-border text-muted-foreground hover:text-foreground absolute -top-2 -right-2 hidden rounded-full border p-1 group-hover:block">
                  <X className="size-3.5" />
                </button>
              </div>
            );
          })}
        </div>
      )}
      <CityPicker open={adding} onOpenChange={setAdding} onPick={(tz) => update((s) => ({ ...s, cities: [...s.cities, { id: uid(), tz, name: cityName(tz) }] }))} />
    </div>
  );
}

function CityPicker({ open, onOpenChange, onPick }: { open: boolean; onOpenChange: (o: boolean) => void; onPick: (tz: string) => void }) {
  const [q, setQ] = useState("");
  const zones = useMemo(() => {
    let z: string[] = [];
    try { z = (Intl as unknown as { supportedValuesOf: (k: string) => string[] }).supportedValuesOf("timeZone"); } catch { z = ["America/New_York", "America/Chicago", "America/Denver", "America/Los_Angeles", "Europe/London", "Europe/Paris", "Asia/Tokyo", "Australia/Sydney"]; }
    return z.filter((x) => x.includes("/") && !x.startsWith("Etc/")).map((tz) => ({ tz, name: cityName(tz), region: tz.split("/")[0].replace(/_/g, " ") })).sort((a, b) => a.name.localeCompare(b.name));
  }, []);
  const shown = zones.filter((z) => !q || `${z.name} ${z.region}`.toLowerCase().includes(q.toLowerCase())).slice(0, 200);
  return (
    <Dialog open={open} onOpenChange={(o) => { onOpenChange(o); if (!o) setQ(""); }}>
      <DialogContent className="flex max-h-[80vh] flex-col sm:max-w-md">
        <DialogHeader><DialogTitle>Add a city</DialogTitle></DialogHeader>
        <div className="relative">
          <Search className="text-muted-foreground absolute top-1/2 left-2.5 size-4 -translate-y-1/2" />
          <Input autoFocus className="pl-8" placeholder="Search cities" value={q} onChange={(e) => setQ(e.target.value)} />
        </div>
        <ul className="divide-border -mx-2 min-h-0 flex-1 divide-y overflow-y-auto">
          {shown.map((z) => (
            <li key={z.tz}>
              <button type="button" className="hover:bg-accent flex w-full items-center justify-between rounded px-3 py-2 text-left text-sm"
                onClick={() => { onPick(z.tz); onOpenChange(false); setQ(""); }}>
                <span><span className="font-medium">{z.name}</span> <span className="text-muted-foreground">{z.region}</span></span>
                <span className="text-muted-foreground tabular-nums">{fmtTime(tzParts(z.tz).h, tzParts(z.tz).mi)}</span>
              </button>
            </li>
          ))}
        </ul>
      </DialogContent>
    </Dialog>
  );
}

// ── Alarm ──

function AlarmTab({ C, update, onBedtime }: { C: ClockState; update: Update; onBedtime: () => void }) {
  const [editing, setEditing] = useState<Alarm | null>(null);
  const [isNew, setIsNew] = useState(false);
  const alarms = [...C.alarms].sort((a, b) => a.h * 60 + a.m - (b.h * 60 + b.m));
  const b = C.bedtime;
  function add() {
    const now = new Date();
    setIsNew(true);
    setEditing({ id: uid(), h: now.getHours(), m: 0, label: "Alarm", repeat: [], sound: "Radar", snooze: true, enabled: true });
  }
  return (
    <div className="mx-auto max-w-3xl px-6 py-6">
      <div className="mb-4 flex items-center justify-between">
        <h2 className="text-lg font-semibold">Alarms</h2>
        <Button size="sm" className="rounded-full" onClick={add}><Plus className="size-4" />Add alarm</Button>
      </div>
      {b?.setup && (
        <>
          <div className="text-muted-foreground mb-1.5 text-xs font-medium tracking-wide uppercase">Bedtime</div>
          <AlarmRow time={hm12(b.wake.h, b.wake.m)} sub={`Wake up, ${repeatText(b.days) || "never"}`} on={b.enabled}
            onToggle={(v) => update((s) => ({ ...s, bedtime: { ...s.bedtime, enabled: v } }))} onOpen={onBedtime} />
          <div className="text-muted-foreground mt-5 mb-1.5 text-xs font-medium tracking-wide uppercase">Other</div>
        </>
      )}
      {alarms.length === 0 ? (
        <div className="text-muted-foreground flex flex-col items-center gap-2 py-16 text-sm"><AlarmClock className="size-10" />No alarms</div>
      ) : (
        <div className="bg-card border-border divide-border divide-y overflow-hidden rounded-2xl border">
          {alarms.map((a) => (
            <AlarmRow key={a.id} bare time={hm12(a.h, a.m)}
              sub={`${a.label || "Alarm"}${repeatText(a.repeat) ? `, ${repeatText(a.repeat)}` : ""}${a.snoozeUntil && a.enabled ? " · snoozed" : ""}`}
              on={a.enabled}
              onToggle={(v) => update((s) => ({ ...s, alarms: s.alarms.map((y) => (y.id === a.id ? { ...y, enabled: v, snoozeUntil: null } : y)) }))}
              onOpen={() => { setIsNew(false); setEditing(a); }} />
          ))}
        </div>
      )}
      {editing && (
        <AlarmDialog alarm={editing} isNew={isNew} onClose={() => setEditing(null)}
          onSave={(a) => update((s) => ({ ...s, alarms: isNew ? [...s.alarms, { ...a, enabled: true, snoozeUntil: null }] : s.alarms.map((y) => (y.id === a.id ? { ...a, enabled: true, snoozeUntil: null } : y)) }))}
          onDelete={() => update((s) => ({ ...s, alarms: s.alarms.filter((y) => y.id !== editing.id) }))} />
      )}
    </div>
  );
}

function AlarmRow({ time, sub, on, onToggle, onOpen, bare }: { time: { t: string; ap: string }; sub: string; on: boolean; onToggle: (v: boolean) => void; onOpen: () => void; bare?: boolean }) {
  return (
    <div className={cn("flex items-center gap-4 px-5 py-3", !bare && "bg-card border-border rounded-2xl border", !on && "opacity-55")}>
      <button type="button" onClick={onOpen} className="min-w-0 flex-1 text-left">
        <div className="text-4xl font-light tabular-nums">{time.t}<span className="text-muted-foreground ml-1.5 text-base">{time.ap}</span></div>
        <div className="text-muted-foreground truncate text-sm">{sub}</div>
      </button>
      <Switch checked={on} onCheckedChange={onToggle} aria-label="On" />
    </div>
  );
}

function TimeInput({ h, m, onChange }: { h: number; m: number; onChange: (h: number, m: number) => void }) {
  return (
    <Input type="time" value={`${pad(h)}:${pad(m)}`} className="h-14 w-full text-center text-3xl tabular-nums"
      onChange={(e) => { const [hh, mm] = e.target.value.split(":").map(Number); if (!Number.isNaN(hh) && !Number.isNaN(mm)) onChange(hh, mm); }} />
  );
}

function DayPicker({ days, onChange }: { days: number[]; onChange: (d: number[]) => void }) {
  const quick: [string, number[]][] = [["Daily", [0, 1, 2, 3, 4, 5, 6]], ["Weekdays", [1, 2, 3, 4, 5]], ["Weekends", [0, 6]], ["Never", []]];
  return (
    <div className="flex flex-col gap-2">
      <div className="flex gap-1.5">
        {DAY3.map((d, i) => {
          const on = days.includes(i);
          return (
            <button key={d} type="button" aria-pressed={on} aria-label={DAYS[i]} onClick={() => onChange(on ? days.filter((x) => x !== i) : [...days, i].sort())}
              className={cn("size-9 rounded-full border text-sm font-medium", on ? "bg-primary text-primary-foreground border-primary" : "border-border hover:bg-accent")}>
              {d[0]}
            </button>
          );
        })}
      </div>
      <div className="flex flex-wrap gap-1">
        {quick.map(([l, d]) => (
          <button key={l} type="button" onClick={() => onChange(d)}
            className={cn("rounded-full border px-2.5 py-0.5 text-xs", [...days].sort().join() === d.join() ? "border-primary text-primary" : "border-border text-muted-foreground hover:bg-accent")}>{l}</button>
        ))}
      </div>
    </div>
  );
}

function SoundSelect({ value, options, onChange }: { value: string; options: string[]; onChange: (v: string) => void }) {
  return (
    <Select value={value} onValueChange={onChange}>
      <SelectTrigger className="w-full"><SelectValue /></SelectTrigger>
      <SelectContent className="max-h-72">{options.map((s) => <SelectItem key={s} value={s}>{s}</SelectItem>)}</SelectContent>
    </Select>
  );
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return <label className="flex flex-col gap-1.5"><span className="text-muted-foreground text-xs font-medium">{label}</span>{children}</label>;
}

function AlarmDialog({ alarm, isNew, onClose, onSave, onDelete }: { alarm: Alarm; isNew: boolean; onClose: () => void; onSave: (a: Alarm) => void; onDelete: () => void }) {
  const [a, setA] = useState<Alarm>(alarm);
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader><DialogTitle>{isNew ? "Add alarm" : "Edit alarm"}</DialogTitle></DialogHeader>
        <div className="flex flex-col gap-4">
          <TimeInput h={a.h} m={a.m} onChange={(h, m) => setA({ ...a, h, m })} />
          <Field label="Label"><Input value={a.label} maxLength={80} onChange={(e) => setA({ ...a, label: e.target.value })} /></Field>
          <Field label={`Repeat · ${repeatText(a.repeat, true)}`}><DayPicker days={a.repeat} onChange={(repeat) => setA({ ...a, repeat })} /></Field>
          <Field label="Sound"><SoundSelect value={a.sound} options={[...SOUNDS, "None"]} onChange={(sound) => setA({ ...a, sound })} /></Field>
          <div className="flex items-center justify-between"><span className="text-sm">Snooze</span><Switch checked={a.snooze} onCheckedChange={(snooze) => setA({ ...a, snooze })} /></div>
        </div>
        <DialogFooter className="flex-row items-center sm:justify-between">
          {!isNew ? <Button variant="ghost" className="text-destructive" onClick={() => { onDelete(); onClose(); }}><Trash2 className="size-4" />Delete</Button> : <span />}
          <div className="flex gap-2">
            <Button variant="outline" onClick={onClose}>Cancel</Button>
            <Button onClick={() => { onSave(a); onClose(); }}>Save</Button>
          </div>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

// ── Bedtime ──

function BedtimeTab({ C, update }: { C: ClockState; update: Update }) {
  const b = C.bedtime;
  const [setup, setSetup] = useState(false);
  if (!b?.setup) {
    return (
      <div className="mx-auto flex max-w-md flex-col items-center gap-4 px-6 py-16 text-center">
        <BedDouble className="text-primary size-14" />
        <h2 className="text-2xl font-semibold">Bedtime</h2>
        <p className="text-muted-foreground text-sm">Pick a wake-up time and how much sleep you need. Clock reminds you when it's time for bed and wakes you up gently, on every device.</p>
        <Button className="rounded-full" onClick={() => setSetup(true)}>Get started</Button>
        {setup && <BedtimeDialog b={b} first onClose={() => setSetup(false)} onSave={(nb) => update((s) => ({ ...s, bedtime: { ...nb, setup: true, enabled: true } }))} />}
      </div>
    );
  }
  const bx = hm12(b.bed.h, b.bed.m), wx = hm12(b.wake.h, b.wake.m);
  const nights = (b.history ?? []).slice(-14);
  const max = Math.max(sleepMinutes(b), ...nights.map((n) => (n.wake - n.bed) / 60000), 1);
  return (
    <div className="mx-auto flex max-w-3xl flex-col gap-6 px-6 py-8">
      <div className="grid grid-cols-2 gap-3">
        <div className="bg-card border-border rounded-2xl border p-5">
          <div className="text-muted-foreground flex items-center gap-1.5 text-sm"><Moon className="size-4" />Bedtime</div>
          <div className="mt-1 text-4xl font-light tabular-nums">{bx.t}<span className="text-muted-foreground ml-1.5 text-base">{bx.ap}</span></div>
        </div>
        <div className="bg-card border-border rounded-2xl border p-5">
          <div className="text-muted-foreground flex items-center gap-1.5 text-sm"><Bell className="size-4" />Wake up</div>
          <div className="mt-1 text-4xl font-light tabular-nums">{wx.t}<span className="text-muted-foreground ml-1.5 text-base">{wx.ap}</span></div>
        </div>
      </div>
      <div className="bg-card border-border flex flex-col gap-3 rounded-2xl border p-5 text-sm">
        <div className="flex items-center justify-between"><span>Bedtime</span><Switch checked={b.enabled} onCheckedChange={(v) => update((s) => ({ ...s, bedtime: { ...s.bedtime, enabled: v } }))} /></div>
        <div className="text-muted-foreground">{Math.floor(sleepMinutes(b) / 60)} hr {sleepMinutes(b) % 60} min of sleep · {repeatText(b.days, true)} · reminder {b.reminder ? `${b.reminder} min before` : "at bedtime"} · {b.sound}</div>
        <div><Button variant="outline" size="sm" onClick={() => setSetup(true)}>Change schedule</Button></div>
      </div>
      <div className="bg-card border-border rounded-2xl border p-5">
        <div className="mb-3 text-sm font-medium">Sleep, last {nights.length || 0} nights</div>
        {nights.length === 0 ? <p className="text-muted-foreground text-sm">Your nights show here once Bedtime has woken you up.</p> : (
          <div className="flex h-32 items-end gap-1.5">
            {nights.map((n, i) => {
              const mins = (n.wake - n.bed) / 60000;
              return (
                <div key={i} className="flex flex-1 flex-col items-center gap-1" title={`${new Date(n.wake).toLocaleDateString([], { month: "short", day: "numeric" })}: ${Math.floor(mins / 60)} hr ${Math.round(mins % 60)} min`}>
                  <div className="bg-primary/70 w-full rounded-t" style={{ height: `${Math.max(4, (mins / max) * 100)}%` }} />
                  <span className="text-muted-foreground text-[10px]">{DAY3[new Date(n.wake).getDay()][0]}</span>
                </div>
              );
            })}
          </div>
        )}
      </div>
      {setup && <BedtimeDialog b={b} onClose={() => setSetup(false)} onSave={(nb) => update((s) => ({ ...s, bedtime: nb }))} />}
    </div>
  );
}

function BedtimeDialog({ b, first, onClose, onSave }: { b: Bedtime; first?: boolean; onClose: () => void; onSave: (b: Bedtime) => void }) {
  const [x, setX] = useState<Bedtime>(structuredClone(b));
  const [hours, setHours] = useState(Math.round((sleepMinutes(b) / 60) * 2) / 2);
  function save() {
    const wm = x.wake.h * 60 + x.wake.m, bm = (((wm - Math.round(hours * 60)) % 1440) + 1440) % 1440;
    onSave({ ...x, bed: { h: Math.floor(bm / 60), m: bm % 60 } });
    onClose();
  }
  const hourOptions = Array.from({ length: 15 }, (_, i) => 5 + i / 2);
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader><DialogTitle>{first ? "Set up Bedtime" : "Bedtime schedule"}</DialogTitle></DialogHeader>
        <div className="flex flex-col gap-4">
          <Field label="Wake up at"><TimeInput h={x.wake.h} m={x.wake.m} onChange={(h, m) => setX({ ...x, wake: { h, m } })} /></Field>
          <Field label="Days"><DayPicker days={x.days} onChange={(days) => setX({ ...x, days })} /></Field>
          <Field label="Hours of sleep">
            <Select value={String(hours)} onValueChange={(v) => setHours(Number(v))}>
              <SelectTrigger className="w-full"><SelectValue /></SelectTrigger>
              <SelectContent>{hourOptions.map((h) => <SelectItem key={h} value={String(h)}>{h} hours</SelectItem>)}</SelectContent>
            </Select>
          </Field>
          <Field label="Bedtime reminder">
            <Select value={String(x.reminder)} onValueChange={(v) => setX({ ...x, reminder: Number(v) })}>
              <SelectTrigger className="w-full"><SelectValue /></SelectTrigger>
              <SelectContent>{[[0, "At bedtime"], [15, "15 minutes before"], [30, "30 minutes before"], [45, "45 minutes before"], [60, "1 hour before"]].map(([v, l]) => <SelectItem key={v} value={String(v)}>{l}</SelectItem>)}</SelectContent>
            </Select>
          </Field>
          <Field label="Wake-up sound"><SoundSelect value={x.sound} options={BED_SOUNDS} onChange={(sound) => setX({ ...x, sound })} /></Field>
          <p className="text-muted-foreground text-xs">Bedtime will be {(() => { const wm = x.wake.h * 60 + x.wake.m, bm = (((wm - Math.round(hours * 60)) % 1440) + 1440) % 1440; return fmtTime(Math.floor(bm / 60), bm % 60); })()}.</p>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>Cancel</Button>
          <Button onClick={save}>Save</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

// ── Stopwatch ──

function StopwatchTab({ C, update, active }: { C: ClockState; update: Update; active: boolean }) {
  const w = C.stopwatch;
  useTick(active && w.running, 50);
  const elapsed = (w.elapsed || 0) + (w.running && w.startedAt ? Date.now() - w.startedAt : 0);
  const laps = w.laps ?? [];
  const lapsTotal = laps.reduce((s, x) => s + x, 0);
  const best = laps.length >= 2 ? Math.min(...laps) : null, worst = laps.length >= 2 ? Math.max(...laps) : null;
  return (
    <div className="mx-auto flex max-w-xl flex-col items-center gap-8 px-6 py-10">
      <div className="text-7xl font-extralight tabular-nums tracking-tight">{durText(elapsed)}</div>
      <div className="flex gap-6">
        {w.running ? (
          <Button size="lg" variant="secondary" className="size-20 rounded-full" onClick={() => update((s) => ({ ...s, stopwatch: { ...s.stopwatch, laps: [...laps, elapsed - lapsTotal] } }))}><Flag className="size-5" />Lap</Button>
        ) : (
          <Button size="lg" variant="secondary" className="size-20 rounded-full" disabled={!elapsed} onClick={() => update((s) => ({ ...s, stopwatch: { running: false, startedAt: null, elapsed: 0, laps: [] } }))}><RotateCcw className="size-5" />Reset</Button>
        )}
        {w.running ? (
          <Button size="lg" className="size-20 rounded-full bg-red-600 text-white hover:bg-red-700" onClick={() => update((s) => ({ ...s, stopwatch: { ...s.stopwatch, elapsed, running: false, startedAt: null } }))}><Pause className="size-5" />Stop</Button>
        ) : (
          <Button size="lg" className="size-20 rounded-full bg-green-600 text-white hover:bg-green-700" onClick={() => update((s) => ({ ...s, stopwatch: { ...s.stopwatch, running: true, startedAt: Date.now() } }))}><Play className="size-5" />Start</Button>
        )}
      </div>
      {(elapsed > 0 || laps.length > 0) && (
        <div className="bg-card border-border divide-border w-full divide-y overflow-hidden rounded-2xl border text-sm tabular-nums">
          <div className="flex justify-between px-5 py-2.5"><span>Lap {laps.length + 1}</span><span>{durText(elapsed - lapsTotal)}</span></div>
          {laps.map((l, i) => ({ l, i })).reverse().map(({ l, i }) => (
            <div key={i} className={cn("flex justify-between px-5 py-2.5", l === best && "text-green-600", l === worst && "text-red-600")}>
              <span>Lap {i + 1}</span><span>{durText(l)}</span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

// ── Timer ──

function TimerTab({ C, update, act, active }: { C: ClockState; update: Update; act: (b: Record<string, unknown>) => Promise<void>; active: boolean }) {
  const t = C.timer;
  useTick(active && t.state === "running", 250);
  const [pick, setPick] = useState(() => ({ h: Math.floor(t.duration / 3600), m: Math.floor(t.duration / 60) % 60, s: t.duration % 60 }));
  const left = t.state === "running" ? Math.max(0, (t.endsAt ?? 0) - Date.now()) : t.state === "paused" ? (t.remaining ?? 0) : t.duration * 1000;
  const ringing = C.ringing.some((r) => r.kind === "timer");
  function start(seconds: number) {
    if (!seconds) return;
    update((s) => ({ ...s, timer: { ...s.timer, duration: seconds, state: "running", endsAt: Date.now() + seconds * 1000, remaining: null } }));
  }
  const R = 130, len = 2 * Math.PI * R;
  return (
    <div className="mx-auto flex max-w-xl flex-col items-center gap-8 px-6 py-10">
      {ringing && (
        <div className="bg-primary/10 text-primary flex w-full items-center justify-between rounded-2xl px-5 py-3 text-sm font-medium">
          <span><Bell className="mr-1.5 inline size-4" />Time's up</span>
          <Button size="sm" onClick={() => void act({ do: "stop", id: "timer" })}>Stop</Button>
        </div>
      )}
      {t.state === "idle" ? (
        <>
          <div className="flex items-end gap-3">
            {([["h", "hours", 23], ["m", "min", 59], ["s", "sec", 59]] as const).map(([k, unit, max]) => (
              <label key={k} className="flex flex-col items-center gap-1">
                <Input type="number" min={0} max={max} value={pick[k]} onChange={(e) => setPick({ ...pick, [k]: Math.max(0, Math.min(max, Number(e.target.value) || 0)) })}
                  className="h-20 w-24 text-center text-4xl font-light tabular-nums" />
                <span className="text-muted-foreground text-xs">{unit}</span>
              </label>
            ))}
          </div>
          <div className="flex flex-wrap justify-center gap-2">
            {[1, 3, 5, 10, 15, 30, 60].map((m) => (
              <Button key={m} variant="outline" size="sm" className="rounded-full" onClick={() => { setPick({ h: Math.floor(m / 60), m: m % 60, s: 0 }); start(m * 60); }}>
                {m < 60 ? `${m} min` : "1 hr"}
              </Button>
            ))}
          </div>
        </>
      ) : (
        <div className="relative flex size-72 items-center justify-center">
          <svg viewBox="-150 -150 300 300" className="absolute inset-0" aria-hidden>
            <circle r={R} className="fill-none stroke-muted" strokeWidth={8} />
            <circle r={R} className="fill-none stroke-orange-500" strokeWidth={8} strokeLinecap="round" strokeDasharray={len}
              strokeDashoffset={len * (1 - left / Math.max(1, t.duration * 1000))} transform="rotate(-90)" />
          </svg>
          <div className="text-center">
            <div className="text-5xl font-extralight tabular-nums">{hmsText(left / 1000)}</div>
            <div className={cn("text-muted-foreground mt-1 text-sm", t.state === "paused" && "opacity-50")}>
              <Bell className="mr-1 inline size-3" />{(() => { const d = new Date(t.state === "running" ? (t.endsAt ?? 0) : Date.now() + left); return fmtTime(d.getHours(), d.getMinutes()); })()}
            </div>
          </div>
        </div>
      )}
      <div className="flex gap-6">
        <Button size="lg" variant="secondary" className="size-20 rounded-full" disabled={t.state === "idle"}
          onClick={() => update((s) => ({ ...s, timer: { ...s.timer, state: "idle", endsAt: null, remaining: null } }))}>Cancel</Button>
        {t.state === "running" ? (
          <Button size="lg" className="size-20 rounded-full bg-orange-500 text-white hover:bg-orange-600"
            onClick={() => update((s) => ({ ...s, timer: { ...s.timer, state: "paused", remaining: left, endsAt: null } }))}><Pause className="size-5" />Pause</Button>
        ) : t.state === "paused" ? (
          <Button size="lg" className="size-20 rounded-full bg-green-600 text-white hover:bg-green-700"
            onClick={() => update((s) => ({ ...s, timer: { ...s.timer, state: "running", endsAt: Date.now() + (s.timer.remaining ?? 0), remaining: null } }))}><Play className="size-5" />Resume</Button>
        ) : (
          <Button size="lg" className="size-20 rounded-full bg-green-600 text-white hover:bg-green-700" disabled={!(pick.h || pick.m || pick.s)}
            onClick={() => start(pick.h * 3600 + pick.m * 60 + pick.s)}><Play className="size-5" />Start</Button>
        )}
      </div>
      <div className="w-full max-w-xs">
        <Field label="When the timer ends"><SoundSelect value={t.sound} options={[...SOUNDS, "Stop Playing"]} onChange={(sound) => update((s) => ({ ...s, timer: { ...s.timer, sound } }), true)} /></Field>
      </div>
    </div>
  );
}
