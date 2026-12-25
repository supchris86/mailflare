"use client";

// Post for Windows: Mailflare's Calls, natively. Start a voice or video call, see your rooms (the ones you started and
// your calendar events' calls), copy or email the link, delete a room. The call itself opens in a window of its own:
// Mailflare's call page (Cloudflare RealtimeKit), signed in as Post is, which closes when you leave the call.

import { useCallback, useEffect, useState } from "react";
import { CalendarClock, Copy, Link2, Loader2, Mail, Phone, RefreshCw, Trash2, Video } from "lucide-react";
import { toast } from "sonner";

import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { send } from "@/lib/app-bus";
import { native } from "@/lib/mailflare";
import { cn } from "@/lib/utils";

interface Meeting { id: string; joinUrl: string; startsAt: number; endsAt: number; instant: boolean; video: boolean }

const errText = (e: unknown) => String(e instanceof Error ? e.message : e).replace(/^\d+\s*/, "");

/** Opens a call in its own window, signed in to Mailflare when the link is this Mailflare's. */
export async function joinCall(origin: string, joinUrl: string, title: string) {
  const u = new URL(joinUrl);
  const id = u.pathname.split("/").filter(Boolean).pop() ?? "call";
  let address = joinUrl;
  if (origin && u.origin === new URL(origin).origin) {
    const signed = await native<string | null>("MailflareWebSignInUrl", u.pathname + u.search).catch(() => null);
    if (signed) address = signed;
  }
  await native("OpenCallWindow", id, address, title);
}

function when(m: Meeting): string {
  const s = new Date(m.startsAt), e = new Date(m.endsAt), now = new Date();
  const day = s.toDateString() === now.toDateString() ? "Today" : s.toLocaleDateString([], { weekday: "short", month: "short", day: "numeric" });
  const t = (d: Date) => d.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
  return m.instant ? `Started ${day.toLowerCase() === "today" ? "today" : day} at ${t(s)}` : `${day}, ${t(s)} – ${t(e)}`;
}

export function CallsShell({ active, origin }: { active: boolean; origin: string }) {
  const [meetings, setMeetings] = useState<Meeting[] | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState("");
  const [link, setLink] = useState("");
  const [del, setDel] = useState<Meeting | null>(null);

  const load = useCallback(async () => {
    try {
      const r = await native<{ meetings?: Meeting[] }>("CallsList");
      setMeetings(r?.meetings ?? []);
      setError("");
    } catch (e) {
      setError(errText(e));
      setMeetings((m) => m ?? []);
    }
  }, []);

  useEffect(() => { if (active) void load(); }, [active, load]);

  async function start(video: boolean) {
    setBusy(video ? "video" : "voice");
    try {
      const r = await native<{ meetingId: string; joinUrl: string }>("CallsStart", video);
      await joinCall(origin, r.joinUrl, video ? "Video call" : "Call");
      void load();
    } catch (e) {
      toast.error(errText(e) || "Couldn't start the call.");
    } finally {
      setBusy("");
    }
  }

  async function join(m: Meeting) {
    setBusy(m.id);
    try {
      await joinCall(origin, m.joinUrl, m.video ? "Video call" : "Call");
    } catch (e) {
      toast.error(errText(e));
    } finally {
      setBusy("");
    }
  }

  async function joinLink() {
    const raw = link.trim();
    let u: URL;
    try { u = new URL(raw); } catch { toast.error("That isn't a call link."); return; }
    if (u.protocol !== "https:" || !u.pathname.startsWith("/calls/")) { toast.error("Paste a Mailflare call link (…/calls/…)."); return; }
    setBusy("link");
    try {
      await joinCall(origin, raw, "Call");
      setLink("");
    } catch (e) {
      toast.error(errText(e));
    } finally {
      setBusy("");
    }
  }

  function copy(m: Meeting) {
    void navigator.clipboard.writeText(m.joinUrl).then(() => toast.success("Link copied"), () => toast.error("Couldn't copy the link."));
  }

  function invite(m: Meeting) {
    send("navigate", { module: "mail" });
    send("compose", {
      to: "",
      subject: m.video ? "Join my video call" : "Join my call",
      body: `Join my ${m.video ? "video call" : "call"} here:\n${m.joinUrl}\n\nNo account needed: open the link, type your name and join.`,
    });
  }

  async function remove(m: Meeting) {
    setBusy(m.id);
    try {
      await native("CallsDelete", m.id);
      setMeetings((list) => (list ?? []).filter((x) => x.id !== m.id));
      toast("Room deleted");
    } catch (e) {
      toast.error(errText(e));
    } finally {
      setBusy("");
    }
  }

  const now = Date.now();
  const mine = (meetings ?? []).filter((m) => m.instant);
  const events = (meetings ?? []).filter((m) => !m.instant).sort((a, b) => a.startsAt - b.startsAt);
  const upcoming = events.filter((m) => m.endsAt >= now);
  const past = events.filter((m) => m.endsAt < now).reverse();

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="titlebar border-border flex shrink-0 items-center gap-3 border-b px-5 py-2">
        <Video className="text-muted-foreground size-4" />
        <span className="text-sm font-medium">Calls</span>
        <div className="flex-1" />
        <Button variant="ghost" size="icon" aria-label="Refresh" title="Refresh" onClick={() => void load()}><RefreshCw className="size-4" /></Button>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto flex max-w-3xl flex-col gap-8 px-6 py-8">
          <section className="flex flex-col items-center gap-5 text-center">
            <div className="bg-primary/10 text-primary flex size-16 items-center justify-center rounded-full"><Video className="size-8" /></div>
            <div>
              <h1 className="text-2xl font-semibold">Start a call</h1>
              <p className="text-muted-foreground mt-1 text-sm">Anyone with the link can join from a browser, no account needed.</p>
            </div>
            <div className="flex flex-wrap justify-center gap-3">
              <Button size="lg" className="rounded-full" disabled={!!busy} onClick={() => void start(true)}>
                {busy === "video" ? <Loader2 className="size-4 animate-spin" /> : <Video className="size-4" />}Start a video call
              </Button>
              <Button size="lg" variant="outline" className="rounded-full" disabled={!!busy} onClick={() => void start(false)}>
                {busy === "voice" ? <Loader2 className="size-4 animate-spin" /> : <Phone className="size-4" />}Start a call
              </Button>
            </div>
            <form className="flex w-full max-w-md gap-2" onSubmit={(e) => { e.preventDefault(); void joinLink(); }}>
              <div className="relative flex-1">
                <Link2 className="text-muted-foreground absolute top-1/2 left-2.5 size-4 -translate-y-1/2" />
                <Input className="pl-8" placeholder="Join with a call link" value={link} onChange={(e) => setLink(e.target.value)} />
              </div>
              <Button type="submit" variant="secondary" disabled={!link.trim() || !!busy}>{busy === "link" ? <Loader2 className="size-4 animate-spin" /> : "Join"}</Button>
            </form>
          </section>

          {error && <p className="text-destructive text-center text-sm">{error}</p>}
          {meetings === null && !error && <div className="flex justify-center"><Loader2 className="text-muted-foreground size-5 animate-spin" /></div>}

          {upcoming.length > 0 && <Rooms title="From your calendar" icon={CalendarClock} list={upcoming} />}
          {mine.length > 0 && <Rooms title="Calls you started" icon={Phone} list={mine} note="Deleted automatically a week after they were started." />}
          {past.length > 0 && <Rooms title="Past calendar calls" icon={CalendarClock} list={past} dim />}
          {meetings && meetings.length === 0 && !error && <p className="text-muted-foreground text-center text-sm">No rooms yet. Calls you start, and video calls on your calendar events, show here.</p>}
        </div>
      </div>

      <AlertDialog open={!!del} onOpenChange={(o) => !o && setDel(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete this room?</AlertDialogTitle>
            <AlertDialogDescription>Everyone in it is removed and the link stops working.</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction onClick={() => { if (del) void remove(del); setDel(null); }}>Delete</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );

  function Rooms({ title, icon: Icon, list, note, dim }: { title: string; icon: typeof Phone; list: Meeting[]; note?: string; dim?: boolean }) {
    return (
      <section>
        <div className="mb-2 flex items-baseline justify-between">
          <h2 className="flex items-center gap-1.5 text-sm font-semibold"><Icon className="text-muted-foreground size-4" />{title}</h2>
          {note && <span className="text-muted-foreground text-xs">{note}</span>}
        </div>
        <div className="bg-card border-border divide-border divide-y overflow-hidden rounded-2xl border">
          {list.map((m) => {
            const live = m.startsAt <= now && m.endsAt >= now && !m.instant;
            return (
              <div key={m.id} className={cn("flex items-center gap-3 px-4 py-3", dim && "opacity-70")}>
                <div className={cn("flex size-9 shrink-0 items-center justify-center rounded-full", m.video ? "bg-primary/10 text-primary" : "bg-green-500/10 text-green-600")}>
                  {m.video ? <Video className="size-4" /> : <Phone className="size-4" />}
                </div>
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-2 text-sm font-medium">
                    {m.video ? "Video call" : "Call"}
                    {live && <span className="rounded-full bg-red-500/15 px-1.5 py-0.5 text-[10px] font-semibold text-red-600 uppercase">Now</span>}
                  </div>
                  <div className="text-muted-foreground truncate text-xs">{when(m)}</div>
                </div>
                <Button variant="ghost" size="icon" title="Copy link" aria-label="Copy link" onClick={() => copy(m)}><Copy className="size-4" /></Button>
                <Button variant="ghost" size="icon" title="Invite by email" aria-label="Invite by email" onClick={() => invite(m)}><Mail className="size-4" /></Button>
                {m.instant && (
                  <Button variant="ghost" size="icon" title="Delete room" aria-label="Delete room" disabled={busy === m.id} onClick={() => setDel(m)}><Trash2 className="size-4" /></Button>
                )}
                <Button size="sm" className="rounded-full" disabled={!!busy} onClick={() => void join(m)}>
                  {busy === m.id ? <Loader2 className="size-4 animate-spin" /> : null}Join
                </Button>
              </div>
            );
          })}
        </div>
      </section>
    );
  }
}
