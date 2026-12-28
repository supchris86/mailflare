"use client";

// Post for Windows: the home page, laid out like Google's. Post's logo (dressed up on holidays), one search box for all
// of Post (mail, contacts, events, Drive, notes) with "Ask" for Mailflare's assistant, quick-create buttons, a few
// questions for the assistant, and today at a glance. The web app's home page (worker/home.html) matches it.

import { CalendarAppIcon, CallsAppIcon, ClockAppIcon, ContactsAppIcon, DriveAppIcon, NotesAppIcon, PackagesAppIcon, MessagesAppIcon, MailAppIcon, BookingAppIcon, SettingsAppIcon, isAppPicture } from "@/lib/app-icons";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AlarmClock, ArrowRight, Package, CalendarDays, FileText, HardDrive, LayoutGrid, Loader2, Mail, MailOpen, NotebookPen, Plus, Search, Sparkles, Square, UserRound, Video, X } from "lucide-react";
import { toast } from "sonner";

import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { joinCall } from "@/components/calls/calls-shell";
import { arrivingToday, dayText, packagesCall, type Pkg } from "@/components/packages/packages-shell";
import { PostLogo, holidayName, holidayOf } from "@/components/home/post-logo";
import { api, Events, onEvent, type EmailSummary, type FileNode } from "@/lib/api";
import { requestCalendarOpen, requestOpenEmail, send, type Module } from "@/lib/app-bus";
import { toRFC3339 } from "@/lib/date";
import { DRIVE_ACCOUNT, native } from "@/lib/mailflare";
import * as tn from "@/lib/tasks-notes";
import { cn } from "@/lib/utils";

interface Ev { accountId: string; eventId: string; recurrenceId: string; title: string; location: string; start: string; end: string; allDay: boolean }
interface Rec { name: string; email: string }
interface AgentMsg { role: "user" | "assistant"; text: string; tools: { name: string; state: string }[]; pending?: boolean }

const APPS: { id: Module; label: string; icon: typeof Mail; color: string }[] = [
  { id: "mail", label: "Mail", icon: MailAppIcon, color: "#4285F4" },
  { id: "calendar", label: "Calendar", icon: CalendarAppIcon, color: "#34A853" },
  { id: "contacts", label: "Contacts", icon: ContactsAppIcon, color: "#EA4335" },
  { id: "files", label: "Drive", icon: DriveAppIcon, color: "#FBBC05" },
  { id: "tasks", label: "Tasks & Notes", icon: NotesAppIcon, color: "#9334E6" },
  { id: "clock", label: "Clock", icon: ClockAppIcon, color: "#F57C00" },
  { id: "calls", label: "Calls", icon: CallsAppIcon, color: "#0B8043" },
  { id: "booking", label: "Booking", icon: BookingAppIcon, color: "#1A73E8" },
  { id: "messages", label: "Messages", icon: MessagesAppIcon, color: "#1A73E8" },
  { id: "packages", label: "Packages", icon: PackagesAppIcon, color: "#8D6E63" },
  { id: "settings", label: "Settings", icon: SettingsAppIcon, color: "#5F6368" },
];
const PROMPTS = ["Summarize my unread mail", "What's on my calendar this week?", "Which emails are waiting on my reply?"];
const HERE = (() => { try { return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC"; } catch { return "UTC"; } })();
const uid = () => Array.from(crypto.getRandomValues(new Uint8Array(8)), (b) => b.toString(16).padStart(2, "0")).join("");
const go = (module: Module) => send("navigate", { module });

function nextHalfHour() {
  const s = new Date();
  s.setSeconds(0, 0);
  s.setMinutes(s.getMinutes() < 30 ? 30 : 60);
  return s;
}
const dayKey = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
function whenText(start: Date, allDay: boolean) {
  const now = new Date();
  const tomorrow = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1);
  const day = start.toDateString() === now.toDateString() ? "Today" : start.toDateString() === tomorrow.toDateString() ? "Tomorrow" : start.toLocaleDateString([], { weekday: "short", month: "short", day: "numeric" });
  return allDay ? day : `${day}, ${start.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}`;
}

export function HomeShell({ active, origin, email }: { active: boolean; origin: string; email: string }) {
  const holiday = useMemo(() => holidayOf(), []);
  const [q, setQ] = useState("");
  const [focused, setFocused] = useState(false);
  const [mail, setMail] = useState<EmailSummary[]>([]);
  const [people, setPeople] = useState<Rec[]>([]);
  const [events, setEvents] = useState<Ev[]>([]);
  const [files, setFiles] = useState<FileNode[]>([]);
  const [searching, setSearching] = useState(false);
  const [unread, setUnread] = useState(0);
  const [nextEvent, setNextEvent] = useState<Ev | null>(null);
  const [nextAlarm, setNextAlarm] = useState<number | null>(null);
  const [packages, setPackages] = useState<Pkg[] | null>(null);
  const [chat, setChat] = useState<AgentMsg[]>([]);
  const [asking, setAsking] = useState<string | null>(null);
  const conversation = useRef("");
  const yearEvents = useRef<Ev[] | null>(null);
  const input = useRef<HTMLInputElement>(null);

  // ── today at a glance ──
  useEffect(() => {
    if (!active) return;
    api.getUnreadTotal().then(setUnread).catch(() => {});
    const now = new Date();
    api.listEvents(toRFC3339(now), toRFC3339(new Date(now.getTime() + 7 * 86400000)))
      .then((list) => {
        const up = ((list ?? []) as unknown as Ev[]).filter((e) => new Date(e.end) > now).sort((a, b) => +new Date(a.start) - +new Date(b.start));
        setNextEvent(up.find((e) => !e.allDay) ?? up[0] ?? null);
      })
      .catch(() => {});
    if (origin) {
      packagesCall<{ packages: Pkg[] }>("list").then((s) => setPackages(s.packages ?? [])).catch(() => setPackages(null));
      native<{ state?: { alarms?: { h: number; m: number; repeat: number[]; enabled: boolean; snoozeUntil?: number | null }[] } }>("ClockState")
        .then((a) => {
          const t = Date.now();
          let best = Infinity;
          for (const al of a?.state?.alarms ?? []) {
            if (!al.enabled) continue;
            if (al.snoozeUntil) { best = Math.min(best, al.snoozeUntil); continue; }
            for (let k = 0; k < 8; k++) {
              const c = new Date(now.getFullYear(), now.getMonth(), now.getDate() + k, al.h, al.m);
              if (c.getTime() > t && (!al.repeat?.length || al.repeat.includes(c.getDay()))) { best = Math.min(best, c.getTime()); break; }
            }
          }
          setNextAlarm(best === Infinity ? null : best);
        })
        .catch(() => {});
    }
  }, [active, origin]);
  useEffect(() => onEvent(Events.unread, (n: number) => setUnread(n)), []);

  // ── search all of Post ──
  useEffect(() => {
    const term = q.trim();
    if (term.length < 2 || asking !== null || chat.length) {
      setMail([]); setPeople([]); setEvents([]); setFiles([]);
      return;
    }
    const t = setTimeout(async () => {
      setSearching(true);
      const lower = term.toLowerCase();
      const scope = { kind: "all", view: "", accountId: "", mailboxId: "", from: "", to: "", subject: "", body: "", after: "", before: "", minSize: 0, maxSize: 0, unread: false, read: false };
      const tasks: Promise<unknown>[] = [
        api.searchEmailsScoped(scope as never, term, 6).then((r) => setMail((r ?? []).slice(0, 6))).catch(() => setMail([])),
        api.searchRecipients(term).then((r) => setPeople(((r ?? []) as Rec[]).slice(0, 4))).catch(() => setPeople([])),
        (async () => {
          if (!yearEvents.current) {
            const now = new Date();
            const list = await api.listEvents(toRFC3339(new Date(now.getTime() - 30 * 86400000)), toRFC3339(new Date(now.getTime() + 365 * 86400000))).catch(() => []);
            yearEvents.current = (list ?? []) as unknown as Ev[];
          }
          const now = Date.now();
          setEvents(yearEvents.current
            .filter((e) => `${e.title} ${e.location}`.toLowerCase().includes(lower))
            .sort((a, b) => Math.abs(+new Date(a.start) - now) - Math.abs(+new Date(b.start) - now))
            .slice(0, 4));
        })(),
      ];
      if (origin) tasks.push(api.searchFiles(DRIVE_ACCOUNT, term).then((r) => setFiles((r ?? []).slice(0, 4))).catch(() => setFiles([])));
      await Promise.all(tasks);
      setSearching(false);
    }, 220);
    return () => clearTimeout(t);
  }, [q, origin, asking, chat.length]);
  const notes = useMemo(() => {
    const term = q.trim().toLowerCase();
    if (term.length < 2 || !origin) return [];
    try { return tn.notes().filter((n) => n.text.toLowerCase().includes(term)).slice(0, 4); } catch { return []; }
  }, [q, origin]);
  const anyResults = mail.length + people.length + events.length + files.length + notes.length > 0;

  // ── the assistant ──
  useEffect(() => onEvent("agent:event", (m: { reqId: string; ev?: Record<string, unknown>; done?: boolean; error?: string; conversationId?: string }) => {
    if (!m || m.reqId !== asking) return;
    if (m.done) {
      if (m.conversationId) conversation.current = m.conversationId;
      if (m.error) toast.error(m.error.replace(/^\d+\s*/, ""));
      setChat((c) => c.map((x, i) => (i === c.length - 1 ? { ...x, pending: false } : x)));
      setAsking(null);
      return;
    }
    const ev = m.ev ?? {};
    setChat((c) => {
      const last = c[c.length - 1];
      if (!last || last.role !== "assistant") return c;
      let next = last;
      if (ev.type === "text") next = { ...last, text: last.text + String(ev.text ?? "") };
      else if (ev.type === "reclassify" && last.text.endsWith(String(ev.text ?? ""))) next = { ...last, text: last.text.slice(0, -String(ev.text).length) };
      else if (ev.type === "tool") {
        const name = String(ev.name ?? "tool"), state = String(ev.state ?? "");
        const tools = last.tools.some((t) => t.name === name) ? last.tools.map((t) => (t.name === name ? { name, state } : t)) : [...last.tools, { name, state }];
        next = { ...last, tools };
      } else if (ev.type === "error") toast.error(String(ev.message ?? "The assistant ran into a problem."));
      return [...c.slice(0, -1), next];
    });
  }), [asking]);

  async function ask(text: string) {
    const question = text.trim();
    if (!question || asking) return;
    if (!origin) { toast.error("Ask works with Mailflare's assistant: sign in to Mailflare in Post."); return; }
    const id = uid();
    setAsking(id);
    setChat((c) => [...c, { role: "user", text: question, tools: [] }, { role: "assistant", text: "", tools: [], pending: true }]);
    setQ("");
    try {
      await native("AgentAsk", id, question, conversation.current, HERE);
    } catch (e) {
      toast.error(String(e instanceof Error ? e.message : e).replace(/^\d+\s*/, ""));
      setChat((c) => c.slice(0, -2));
      setAsking(null);
    }
  }
  function stop() {
    if (asking) void native("AgentStop", asking).catch(() => {});
  }
  function clearChat() {
    stop();
    setChat([]);
    conversation.current = "";
    setAsking(null);
  }

  // ── actions ──
  const newEmail = () => { go("mail"); send("compose", { to: "" }); };
  const newEvent = () => {
    const start = nextHalfHour(), end = new Date(start.getTime() + 3600000);
    requestCalendarOpen({ day: dayKey(start), target: { kind: "new", start: start.toISOString(), end: end.toISOString(), allDay: false } });
  };
  const newNote = () => { go("tasks"); setTimeout(() => window.dispatchEvent(new CustomEvent("post:new-note")), 150); };
  const startCall = useCallback(async () => {
    try {
      const r = await native<{ joinUrl: string }>("CallsStart", true);
      await joinCall(origin, r.joinUrl, "Video call");
    } catch (e) { toast.error(String(e instanceof Error ? e.message : e).replace(/^\d+\s*/, "")); }
  }, [origin]);
  function searchMail(term: string) {
    go("mail");
    setTimeout(() => window.dispatchEvent(new CustomEvent("post:mail-search", { detail: term })), 120);
  }
  function submit() {
    const term = q.trim();
    if (!term) return;
    if (chat.length) void ask(term);
    else searchMail(term);
  }

  // The apps grid closes when an app is chosen (Home stays mounted underneath, so it wouldn't otherwise).
  const [appsOpen, setAppsOpen] = useState(false);

  const showResults = focused && q.trim().length >= 2 && !chat.length;
  const initial = (email || "?").trim().charAt(0).toUpperCase();

  return (
    <div className="flex h-full min-h-0 flex-col">
      {/* Top bar, like Google's: links, the apps grid, your account. */}
      <header className="titlebar flex shrink-0 items-center justify-end gap-4 px-5 py-2.5 text-sm">
        <button type="button" className="hover:underline" onClick={() => go("mail")}>Mail</button>
        {origin && <button type="button" className="hover:underline" onClick={() => go("files")}>Drive</button>}
        <Popover open={appsOpen && active} onOpenChange={setAppsOpen}>
          <PopoverTrigger asChild>
            <button type="button" aria-label="Post apps" title="Post apps" className="hover:bg-accent rounded-full p-2"><LayoutGrid className="size-5" /></button>
          </PopoverTrigger>
          <PopoverContent align="end" className="w-80 rounded-3xl p-3">
            <div className="grid grid-cols-3 gap-1">
              {APPS.filter((a) => origin || !["tasks", "clock", "calls", "booking", "packages", "messages"].includes(a.id)).map((a) => (
                <button key={a.id} type="button" onClick={() => { setAppsOpen(false); go(a.id); }} className="hover:bg-accent flex flex-col items-center gap-1.5 rounded-2xl px-2 py-3 text-xs">
                  {isAppPicture(a.icon) ? <span className="flex size-11 items-center justify-center"><a.icon className="size-10" /></span>
                    : <span className="flex size-11 items-center justify-center rounded-full" style={{ background: `${a.color}1f`, color: a.color }}><a.icon className="size-5" /></span>}
                  {a.label}
                </button>
              ))}
            </div>
          </PopoverContent>
        </Popover>
        <button type="button" onClick={() => go("settings")} title={email} aria-label="Account and settings"
          className="flex size-9 items-center justify-center rounded-full bg-[#1a73e8] text-sm font-medium text-white ring-2 ring-[#4285F4]/40 ring-offset-2 ring-offset-background">
          {initial}
        </button>
      </header>

      <main className="flex min-h-0 flex-1 flex-col items-center overflow-y-auto px-6">
        <div className={cn("flex w-full max-w-[720px] flex-col items-center transition-all", chat.length ? "pt-6" : "pt-[8vh]")}>
          {!chat.length && <PostLogo holiday={holiday} />}
          {!chat.length && holiday && <div className="text-muted-foreground mt-3 text-sm">{holidayName(holiday)}</div>}

          {chat.length > 0 && (
            <div className="mb-4 flex w-full flex-col gap-4">
              <div className="flex items-center justify-between">
                <span className="flex items-center gap-2 text-sm font-medium"><Sparkles className="size-4 text-[#9334E6]" />Ask Post</span>
                <button type="button" onClick={clearChat} className="text-muted-foreground hover:text-foreground flex items-center gap-1 text-xs"><X className="size-3.5" />New search</button>
              </div>
              {chat.map((m, i) => (m.role === "user" ? (
                <div key={i} className="bg-muted self-end rounded-3xl rounded-br-lg px-4 py-2.5 text-sm">{m.text}</div>
              ) : (
                <div key={i} className="flex flex-col gap-2">
                  {m.tools.length > 0 && (
                    <div className="flex flex-wrap gap-1.5">
                      {m.tools.map((t) => (
                        <span key={t.name} className="text-muted-foreground bg-muted/60 flex items-center gap-1 rounded-full px-2.5 py-0.5 text-xs">
                          {t.state === "running" ? <Loader2 className="size-3 animate-spin" /> : <Search className="size-3" />}{t.name.replace(/[_-]/g, " ")}
                        </span>
                      ))}
                    </div>
                  )}
                  <div className="text-[15px] leading-relaxed whitespace-pre-wrap">
                    {m.text ? renderLite(m.text) : m.pending ? <span className="text-muted-foreground flex items-center gap-2 text-sm"><Loader2 className="size-4 animate-spin" />Thinking…</span> : null}
                  </div>
                </div>
              )))}
            </div>
          )}

          {/* The search box */}
          <div className={cn("relative w-full", !chat.length && "mt-8")}>
            <div className={cn("bg-background flex h-14 items-center gap-1 rounded-full border px-2 shadow-sm transition-shadow", (focused || q) && "shadow-md", showResults && (anyResults || searching) && "rounded-b-none rounded-t-[28px] border-b-transparent")}>
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <button type="button" aria-label="New" title="New" className="hover:bg-accent rounded-full p-2.5"><Plus className="size-5" /></button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="start">
                  <DropdownMenuItem onSelect={newEmail}><Mail className="size-4" />New email</DropdownMenuItem>
                  <DropdownMenuItem onSelect={newEvent}><CalendarDays className="size-4" />New event</DropdownMenuItem>
                  {origin && <DropdownMenuItem onSelect={newNote}><NotebookPen className="size-4" />New note</DropdownMenuItem>}
                  {origin && <DropdownMenuItem onSelect={() => void startCall()}><Video className="size-4" />Start a video call</DropdownMenuItem>}
                </DropdownMenuContent>
              </DropdownMenu>
              <input
                ref={input}
                value={q}
                onChange={(e) => setQ(e.target.value)}
                onFocus={() => setFocused(true)}
                onBlur={() => setTimeout(() => setFocused(false), 150)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") { e.preventDefault(); if (e.ctrlKey || e.metaKey) void ask(q); else submit(); }
                  if (e.key === "Escape") setQ("");
                }}
                placeholder={chat.length ? "Ask a follow-up" : "Search mail, people, events, files and notes"}
                className="h-full min-w-0 flex-1 bg-transparent px-2 text-base outline-none"
                aria-label="Search Post"
              />
              {q && <button type="button" aria-label="Clear" onClick={() => { setQ(""); input.current?.focus(); }} className="text-muted-foreground hover:text-foreground rounded-full p-2"><X className="size-4" /></button>}
              {asking ? (
                <button type="button" onClick={stop} className="bg-muted hover:bg-accent flex items-center gap-1.5 rounded-full px-4 py-2 text-sm font-medium"><Square className="size-3.5 fill-current" />Stop</button>
              ) : (
                <button type="button" onClick={() => void ask(q)} disabled={!q.trim() && !chat.length} title="Ask Mailflare's assistant (Ctrl+Enter)"
                  className="bg-muted hover:bg-accent flex items-center gap-1.5 rounded-full px-4 py-2 text-sm font-medium disabled:opacity-60">
                  <Sparkles className="size-4 text-[#9334E6]" />Ask
                </button>
              )}
            </div>
            {showResults && (anyResults || searching) && (
              <div className="bg-background absolute inset-x-0 top-14 z-20 max-h-[60vh] overflow-y-auto rounded-b-[28px] border border-t-0 pb-3 shadow-md">
                <div className="border-border mx-4 border-t" />
                {searching && !anyResults && <div className="text-muted-foreground flex items-center gap-2 px-5 py-3 text-sm"><Loader2 className="size-4 animate-spin" />Searching…</div>}
                <ResultGroup title="Mail" show={mail.length > 0}>
                  {mail.map((m) => (
                    <ResultRow key={`${m.accountId}/${m.id}`} icon={m.isUnread ? Mail : MailOpen}
                      onClick={() => { go("mail"); requestOpenEmail({ accountId: m.accountId, emailId: m.id }); }}
                      title={m.subject || "(no subject)"} sub={`${m.from?.[0]?.name || m.from?.[0]?.email || ""} · ${new Date(m.receivedAt).toLocaleDateString([], { month: "short", day: "numeric" })}`} />
                  ))}
                </ResultGroup>
                <ResultGroup title="People" show={people.length > 0}>
                  {people.map((p) => <ResultRow key={p.email} icon={UserRound} title={p.name || p.email} sub={p.name ? p.email : "Write an email"} onClick={() => { go("mail"); send("compose", { to: p.name ? `${p.name} <${p.email}>` : p.email }); }} />)}
                </ResultGroup>
                <ResultGroup title="Events" show={events.length > 0}>
                  {events.map((e) => (
                    <ResultRow key={`${e.accountId}/${e.eventId}/${e.recurrenceId}`} icon={CalendarDays} title={e.title || "(no title)"} sub={whenText(new Date(e.start), e.allDay) + (e.location ? ` · ${e.location}` : "")}
                      onClick={() => requestCalendarOpen({ day: dayKey(new Date(e.start)), target: { kind: "edit", accountId: e.accountId, eventId: e.eventId, recurrenceId: e.recurrenceId, occurrenceStart: e.start } })} />
                  ))}
                </ResultGroup>
                <ResultGroup title="Drive" show={files.length > 0}>
                  {files.map((f) => <ResultRow key={f.id} icon={f.isDirectory ? HardDrive : FileText} title={f.name} sub={f.isDirectory ? "Folder" : "Open with its app"} onClick={() => { if (f.isDirectory) go("files"); else void api.openFile(f.accountId, f.id).catch((e) => toast.error(String(e))); }} />)}
                </ResultGroup>
                <ResultGroup title="Notes" show={notes.length > 0}>
                  {notes.map((n) => <ResultRow key={n.id} icon={NotebookPen} title={n.text.split("\n")[0] || "Untitled"} sub={n.text.split("\n").slice(1).join(" ").slice(0, 80)} onClick={() => go("tasks")} />)}
                </ResultGroup>
                <div className="mt-2 flex flex-wrap gap-2 px-5">
                  <button type="button" onClick={() => searchMail(q.trim())} className="hover:bg-accent flex items-center gap-1.5 rounded-full border px-3 py-1.5 text-xs"><Search className="size-3.5" />Search all mail for “{q.trim()}”</button>
                  <button type="button" onClick={() => void ask(q)} className="hover:bg-accent flex items-center gap-1.5 rounded-full border px-3 py-1.5 text-xs"><Sparkles className="size-3.5 text-[#9334E6]" />Ask about “{q.trim()}”</button>
                </div>
              </div>
            )}
          </div>

          {!chat.length && (
            <>
              <div className="mt-7 flex flex-wrap justify-center gap-2.5">
                <Chip icon={Mail} onClick={newEmail}>New email</Chip>
                <Chip icon={CalendarDays} onClick={newEvent}>New event</Chip>
                {origin && <Chip icon={NotebookPen} onClick={newNote}>New note</Chip>}
                {origin && <Chip icon={Video} onClick={() => void startCall()}>Start a call</Chip>}
              </div>
              {origin && (
                <div className="mt-3 flex flex-wrap justify-center gap-2.5">
                  {PROMPTS.map((p) => <Chip key={p} icon={Sparkles} iconClass="text-[#9334E6]" onClick={() => void ask(p)}>{p}</Chip>)}
                </div>
              )}
              <div className={cn("mt-10 grid w-full grid-cols-1 gap-3 pb-10", origin && packages ? "sm:grid-cols-2" : "sm:grid-cols-3")}>
                <Glance icon={Mail} color="#4285F4" label="Unread" value={unread ? `${unread > 999 ? "999+" : unread} unread` : "All caught up"} onClick={() => go("mail")} />
                <Glance icon={CalendarDays} color="#34A853" label="Next event" value={nextEvent ? nextEvent.title || "(no title)" : "Nothing this week"} sub={nextEvent ? whenText(new Date(nextEvent.start), nextEvent.allDay) : undefined}
                  onClick={() => (nextEvent ? requestCalendarOpen({ day: dayKey(new Date(nextEvent.start)), target: { kind: "edit", accountId: nextEvent.accountId, eventId: nextEvent.eventId, recurrenceId: nextEvent.recurrenceId, occurrenceStart: nextEvent.start } }) : go("calendar"))} />
                {origin && packages && (() => {
                  const live = packages.filter((p) => !p.archived && p.status !== "delivered");
                  const today = live.filter(arrivingToday);
                  const next = [...live].sort((a, b) => (a.eta ?? 9e15) - (b.eta ?? 9e15))[0];
                  return (
                    <Glance icon={Package} color="#8D6E63" label="Packages"
                      value={today.length ? `${today.length} arriving today` : live.length ? `${live.length} on the way` : "Nothing on the way"}
                      sub={today[0]?.title ?? (next ? `${next.title}${next.eta ? ` · ${dayText(next.eta)}` : ""}` : undefined)}
                      onClick={() => go("packages")} />
                  );
                })()}
                {origin && <Glance icon={AlarmClock} color="#F57C00" label="Next alarm" value={nextAlarm ? new Date(nextAlarm).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" }) : "No alarms set"} sub={nextAlarm ? whenText(new Date(nextAlarm), true) : undefined} onClick={() => go("clock")} />}
              </div>
            </>
          )}
        </div>
      </main>

      <footer className="bg-muted/40 text-muted-foreground flex shrink-0 flex-wrap items-center justify-between gap-3 px-6 py-3 text-sm">
        <div className="flex gap-5">
          <button type="button" className="hover:underline" onClick={() => go("settings")}>Settings</button>
          {origin && <button type="button" className="hover:underline" onClick={() => go("booking")}>Booking</button>}
        </div>
        <div>Your mail, calendar, files and notes in one place</div>
        <div className="flex gap-5">
          {origin && <a className="hover:underline" href={origin} target="_blank" rel="noreferrer">Mailflare on the web</a>}
        </div>
      </footer>
    </div>
  );
}

function Chip({ icon: Icon, iconClass, onClick, children }: { icon: typeof Mail; iconClass?: string; onClick: () => void; children: React.ReactNode }) {
  return (
    <button type="button" onClick={onClick} className="bg-muted/70 hover:bg-accent flex items-center gap-2 rounded-full px-4 py-2.5 text-sm transition-colors">
      <Icon className={cn("size-4", iconClass)} />{children}
    </button>
  );
}

function Glance({ icon: Icon, color, label, value, sub, onClick }: { icon: typeof Mail; color: string; label: string; value: string; sub?: string; onClick: () => void }) {
  return (
    <button type="button" onClick={onClick} className="bg-card border-border hover:shadow-md flex items-center gap-3 rounded-2xl border p-4 text-left transition-shadow">
      <span className="flex size-10 shrink-0 items-center justify-center rounded-full" style={{ background: `${color}1f`, color }}><Icon className="size-5" /></span>
      <span className="min-w-0 flex-1">
        <span className="text-muted-foreground block text-xs">{label}</span>
        <span className="block truncate text-sm font-medium">{value}</span>
        {sub && <span className="text-muted-foreground block truncate text-xs">{sub}</span>}
      </span>
      <ArrowRight className="text-muted-foreground size-4 shrink-0" />
    </button>
  );
}

function ResultGroup({ title, show, children }: { title: string; show: boolean; children: React.ReactNode }) {
  if (!show) return null;
  return (
    <div className="pt-2">
      <div className="text-muted-foreground px-5 py-1 text-[11px] font-medium tracking-wide uppercase">{title}</div>
      {children}
    </div>
  );
}

function ResultRow({ icon: Icon, title, sub, onClick }: { icon: typeof Mail; title: string; sub?: string; onClick: () => void }) {
  return (
    <button type="button" onMouseDown={(e) => e.preventDefault()} onClick={onClick} className="hover:bg-accent flex w-full items-center gap-3 px-5 py-2 text-left">
      <Icon className="text-muted-foreground size-4 shrink-0" />
      <span className="min-w-0 flex-1">
        <span className="block truncate text-sm">{title}</span>
        {sub && <span className="text-muted-foreground block truncate text-xs">{sub}</span>}
      </span>
    </button>
  );
}

/** Light formatting for the assistant's answer: **bold** and `code`; the rest stays plain text. */
function renderLite(text: string) {
  const parts = text.split(/(\*\*[^*]+\*\*|`[^`]+`)/g);
  return parts.map((p, i) =>
    p.startsWith("**") && p.endsWith("**") ? <strong key={i}>{p.slice(2, -2)}</strong>
    : p.startsWith("`") && p.endsWith("`") ? <code key={i} className="bg-muted rounded px-1 text-[13px]">{p.slice(1, -1)}</code>
    : <span key={i}>{p.replace(/^#{1,6}\s+/gm, "")}</span>,
  );
}
