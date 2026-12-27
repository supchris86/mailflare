"use client";

// Post for Windows: Tasks & Notes, natively, on the same Mailflare Drive data as the web app, Post Calendar and
// the Pebble app (lib/tasks-notes.ts). Notes with labels and pins; Reminders with lists, due dates and repeats.

import { useEffect, useMemo, useRef, useState } from "react";
import {
  Bell, CalendarClock, Check, Cloud, ExternalLink, GripVertical, Loader2, Lock, NotebookPen, Pin, PinOff, Plus, RefreshCw, Search,
  ShieldCheck, SlidersHorizontal, Sun, Tag, Trash2, Users, X,
} from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import {
  DropdownMenu, DropdownMenuCheckboxItem, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuRadioGroup,
  DropdownMenuRadioItem, DropdownMenuSeparator, DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/utils";
import { openExternal } from "@/lib/external";
import { drive, type DriveStatus } from "@/lib/mailflare";
import * as tn from "@/lib/tasks-notes";

type View =
  | { kind: "notes"; scope: "all" | tn.Space; label?: string }
  | { kind: "today" } | { kind: "scheduled" } | { kind: "list"; sp: tn.Space; id: string };

const LABEL_COLORS = ["#155DFC", "#188038", "#C5221F", "#E37400", "#8430CE", "#00796B", "#C2185B", "#5F6368"];
const labelColor = (id: string) => LABEL_COLORS[[...id].reduce((h, c) => (h * 31 + c.charCodeAt(0)) >>> 0, 7) % LABEL_COLORS.length];

function dueText(due: number): string {
  const d = new Date(due);
  const today = new Date();
  const sameDay = (a: Date, b: Date) => a.toDateString() === b.toDateString();
  const tomorrow = new Date(today); tomorrow.setDate(today.getDate() + 1);
  const time = d.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
  if (sameDay(d, today)) return `Today, ${time}`;
  if (sameDay(d, tomorrow)) return `Tomorrow, ${time}`;
  return d.toLocaleDateString([], { weekday: "short", month: "short", day: "numeric" }) + `, ${time}`;
}

const toLocalInput = (ts: number | null) => {
  if (ts === null) return "";
  const d = new Date(ts);
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
};

export function TasksNotesShell({ active, origin }: { active: boolean; origin: string }) {
  const st = tn.useTasksNotes();
  const [status, setStatus] = useState<DriveStatus | null>(null);
  const [view, setView] = useState<View>({ kind: "notes", scope: "all" });

  useEffect(() => {
    drive.status().then(setStatus).catch(() => setStatus({ available: false }));
  }, [st.signedOut]);

  useEffect(() => {
    if (!active || !status?.signedIn) return;
    void tn.sync();
    const t = setInterval(() => void tn.sync(), 60_000);
    return () => clearInterval(t);
  }, [active, status?.signedIn]);

  if (!status) return <Centered><Loader2 className="size-5 animate-spin" /></Centered>;
  if (!status.available) {
    return <Centered><p className="text-muted-foreground max-w-sm text-center text-sm">Tasks & Notes works with a Mailflare sign-in.</p></Centered>;
  }
  if (!status.signedIn || st.signedOut) {
    return <DriveSignIn email={status.email ?? ""} onDone={() => { void drive.status().then(setStatus); void tn.sync(); }} />;
  }

  // `st.version` changes with every edit; reading through it keeps these fresh.
  void st.version;
  const allLists = tn.lists();
  const allLabels = tn.labels();

  return (
    <div className="flex h-full">
      <aside className="border-border bg-sidebar flex w-64 shrink-0 flex-col border-r">
        <div className="titlebar flex h-14 shrink-0 items-center gap-2 px-4">
          <NotebookPen className="text-primary size-5" />
          <h1 className="flex-1 font-semibold">Tasks & Notes</h1>
          <Button variant="ghost" size="icon" aria-label="Sync" onClick={() => void tn.sync()}>
            <RefreshCw className={cn("size-4", st.syncing && "animate-spin")} />
          </Button>
          <ConnectionsButton origin={status.origin ?? origin} email={status.email ?? ""} />
        </div>
        <nav className="flex-1 overflow-y-auto px-2 pb-4 text-sm">
          <Heading>Notes</Heading>
          <NavItem icon={NotebookPen} active={view.kind === "notes" && view.scope === "all" && !view.label} onClick={() => setView({ kind: "notes", scope: "all" })}>All notes</NavItem>
          {tn.otherSpaces().length > 0 && (
            <>
              <NavItem icon={Lock} active={view.kind === "notes" && view.scope === "my" && !view.label} onClick={() => setView({ kind: "notes", scope: "my" })}>My notes</NavItem>
              {tn.otherSpaces().filter((sp) => sp === "fam" || tn.open.account(sp)?.colls.some((c) => c.comp === "VJOURNAL")).map((sp) => (
                <NavItem key={sp} icon={sp === "fam" ? Users : Cloud} active={view.kind === "notes" && view.scope === sp && !view.label} onClick={() => setView({ kind: "notes", scope: sp })}>{tn.spaceLabel(sp)} notes</NavItem>
              ))}
            </>
          )}
          {allLabels.map((l) => (
            <NavItem key={l.id} icon={Tag} color={labelColor(l.id)} active={view.kind === "notes" && view.label === l.id}
              onClick={() => setView({ kind: "notes", scope: "all", label: l.id })}>{l.name}</NavItem>
          ))}
          <AddRow placeholder="New label" onAdd={(name) => tn.addLabel("my", name)} />

          <Heading>Reminders</Heading>
          <NavItem icon={Sun} active={view.kind === "today"} onClick={() => setView({ kind: "today" })}>Today</NavItem>
          <NavItem icon={CalendarClock} active={view.kind === "scheduled"} onClick={() => setView({ kind: "scheduled" })}>Scheduled</NavItem>
          {allLists.map((l) => (
            <NavItem key={l.id} icon={l.sp === "fam" ? Users : tn.open.owns(l.sp) ? Cloud : Bell} active={view.kind === "list" && view.id === l.id}
              onClick={() => setView({ kind: "list", sp: l.sp, id: l.id })}>{l.name}{l.sp !== "my" && l.sp !== "fam" ? <span className="text-muted-foreground"> · {tn.spaceLabel(l.sp)}</span> : null}</NavItem>
          ))}
          <AddRow placeholder="New list" onAdd={(name) => { const id = tn.addList("my", name); setView({ kind: "list", sp: "my", id }); }} />
        </nav>
        <div className="text-muted-foreground border-border flex items-center gap-2 border-t px-4 py-2 text-xs">
          <span className="flex-1 truncate">{st.problem ?? (st.lastSync ? `Synced ${new Date(st.lastSync).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}` : "Not synced yet")}</span>
          {origin && <button type="button" className="hover:text-foreground" title="Open in browser" onClick={() => openExternal(`${origin}/tasks-notes`)}><ExternalLink className="size-3.5" /></button>}
        </div>
      </aside>
      <section className="min-w-0 flex-1">
        {view.kind === "notes" ? <NotesView view={view} labels={allLabels} /> : <RemindersView view={view} lists={allLists} />}
      </section>
    </div>
  );
}

// ── Sign-in to Drive ──

export function DriveSignIn({ email, onDone, title = "Tasks & Notes", blurb }: { email: string; onDone: () => void; title?: string; blurb?: string }) {
  const [password, setPassword] = useState("");
  const [challenge, setChallenge] = useState("");
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError("");
    try {
      const step = challenge ? await drive.verify(challenge, code) : await drive.signIn(password);
      if (step.needsCode && step.challengeToken) { setChallenge(step.challengeToken); setPassword(""); return; }
      if (step.signedIn) onDone();
    } catch (err) {
      setError(String(err).replace(/^\d+\s/, ""));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Centered>
      <form onSubmit={submit} className="flex w-full max-w-sm flex-col gap-4">
        <NotebookPen className="text-primary mx-auto size-12" />
        <h1 className="text-center text-2xl font-semibold tracking-tight">{title}</h1>
        <p className="text-muted-foreground text-center text-sm">
          {blurb ?? "Your notes and reminders live in Mailflare Drive. Sign in once to reach them; Mailflare keeps you signed in for 30 days."}
        </p>
        {!challenge ? (
          <Input type="password" autoFocus placeholder={`Password for ${email}`} value={password} onChange={(e) => setPassword(e.target.value)} disabled={busy} />
        ) : (
          <>
            <div className="bg-secondary flex items-start gap-3 rounded-xl p-3 text-sm">
              <ShieldCheck className="text-primary mt-0.5 size-5 shrink-0" />
              <span>Enter the next code from your authenticator app.</span>
            </div>
            <Input autoFocus inputMode="numeric" placeholder="123 456" value={code} onChange={(e) => setCode(e.target.value)} disabled={busy}
              className="text-center text-lg tracking-[0.3em]" />
          </>
        )}
        <Button type="submit" disabled={busy || (challenge ? code.replace(/\s/g, "").length < 6 : !password)}>
          {busy && <Loader2 className="size-4 animate-spin" />}{challenge ? "Verify" : "Sign in to Drive"}
        </Button>
        {error && <p className="text-destructive text-sm" role="alert">{error}</p>}
      </form>
    </Centered>
  );
}

// ── Notes ──


type NoteLayout = "grid" | "masonry" | "list";
type NoteSort = "custom" | "edited" | "created" | "title";
type NoteSize = "s" | "m" | "l";
interface NoteViewPrefs { layout: NoteLayout; sort: NoteSort; size: NoteSize; preview: boolean; pinnedFirst: boolean }
const VIEW_KEY = "post.notesView";
const DEFAULT_VIEW: NoteViewPrefs = { layout: "grid", sort: "custom", size: "m", preview: true, pinnedFirst: true };

/** How notes are shown, kept on this PC (like the layout of Files). */
function useNoteView(): [NoteViewPrefs, (patch: Partial<NoteViewPrefs>) => void] {
  const [v, setV] = useState<NoteViewPrefs>(() => {
    try {
      return { ...DEFAULT_VIEW, ...JSON.parse(localStorage.getItem(VIEW_KEY) ?? "{}") };
    } catch {
      return DEFAULT_VIEW;
    }
  });
  const update = (patch: Partial<NoteViewPrefs>) =>
    setV((cur) => {
      const next = { ...cur, ...patch };
      try { localStorage.setItem(VIEW_KEY, JSON.stringify(next)); } catch { /* private mode */ }
      return next;
    });
  return [v, update];
}

function sortNotes(list: tn.TnNote[], sort: NoteSort): tn.TnNote[] {
  const out = [...list];
  if (sort === "custom") out.sort((a, b) => tn.rank(a) - tn.rank(b));
  else if (sort === "edited") out.sort((a, b) => b.updated - a.updated);
  else if (sort === "created") out.sort((a, b) => b.created - a.created);
  else out.sort((a, b) => (a.text.split("\n")[0] || "\uffff").localeCompare(b.text.split("\n")[0] || "\uffff", undefined, { sensitivity: "base", numeric: true }));
  return out;
}

function NotesView({ view, labels }: { view: Extract<View, { kind: "notes" }>; labels: tn.TnLabel[] }) {
  const [q, setQ] = useState("");
  const [open, setOpen] = useState<string | null>(null);
  const [prefs, setPrefs] = useNoteView();
  const all = tn.notes();
  const shown = sortNotes(all.filter((n) =>
    (view.scope === "all" || n.sp === view.scope) &&
    (!view.label || n.labels.includes(view.label)) &&
    (!q || n.text.toLowerCase().includes(q.toLowerCase()))), prefs.sort);
  const pinned = prefs.pinnedFirst ? shown.filter((n) => n.pinned) : [];
  const others = prefs.pinnedFirst ? shown.filter((n) => !n.pinned) : shown;
  const title = view.label ? labels.find((l) => l.id === view.label)?.name ?? "Label" : view.scope === "my" ? "My notes" : view.scope === "all" ? "Notes" : `${tn.spaceLabel(view.scope) ?? ""} notes`;
  const current = all.find((n) => n.id === open) ?? null;

  function newNote() {
    const sp: tn.Space = view.scope !== "all" && (view.scope === "fam" || tn.open.owns(view.scope)) ? view.scope : "my";
    setOpen(tn.addNote(sp, "", view.label));
  }
  // Post: "New note" from the home page.
  const newNoteRef = useRef(newNote);
  newNoteRef.current = newNote;
  useEffect(() => {
    const on = () => newNoteRef.current();
    window.addEventListener("post:new-note", on);
    return () => window.removeEventListener("post:new-note", on);
  }, []);

  return (
    <div className="flex h-full flex-col">
      <Toolbar title={title}>
        <div className="relative w-64">
          <Search className="text-muted-foreground absolute top-1/2 left-3 size-4 -translate-y-1/2" />
          <Input className="h-9 rounded-full pl-9" placeholder="Search notes" value={q} onChange={(e) => setQ(e.target.value)} />
        </div>
        <NoteViewMenu prefs={prefs} onChange={setPrefs} />
        <Button size="sm" className="h-9 rounded-full" onClick={newNote}><Plus className="size-4" />New note</Button>
      </Toolbar>
      <div className="flex-1 overflow-y-auto px-6 pt-2 pb-8">
        {shown.length === 0 && <p className="text-muted-foreground mt-16 text-center text-sm">{q ? "No notes match." : "No notes here yet."}</p>}
        {pinned.length > 0 && <SectionLabel>Pinned</SectionLabel>}
        <NoteGrid notes={pinned} labels={labels} prefs={prefs} onOpen={setOpen} />
        {pinned.length > 0 && others.length > 0 && <SectionLabel>Others</SectionLabel>}
        <NoteGrid notes={others} labels={labels} prefs={prefs} onOpen={setOpen} />
        {prefs.sort !== "custom" && shown.length > 1 && (
          <p className="text-muted-foreground mt-4 text-center text-xs">To rearrange notes by dragging, choose View → Sort → My order.</p>
        )}
      </div>
      {current && <NoteEditor note={current} labels={labels.filter((l) => l.sp === current.sp)} onClose={() => {
        if (!current.text.trim()) tn.deleteNote(current);
        setOpen(null);
      }} />}
    </div>
  );
}

function NoteViewMenu({ prefs, onChange }: { prefs: NoteViewPrefs; onChange: (patch: Partial<NoteViewPrefs>) => void }) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="outline" size="sm" className="h-9 rounded-full"><SlidersHorizontal className="size-4" />View</Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-56">
        <DropdownMenuLabel>Layout</DropdownMenuLabel>
        <DropdownMenuRadioGroup value={prefs.layout} onValueChange={(v) => onChange({ layout: v as NoteLayout })}>
          <DropdownMenuRadioItem value="grid">Grid</DropdownMenuRadioItem>
          <DropdownMenuRadioItem value="masonry">Masonry (staggered)</DropdownMenuRadioItem>
          <DropdownMenuRadioItem value="list">List</DropdownMenuRadioItem>
        </DropdownMenuRadioGroup>
        <DropdownMenuSeparator />
        <DropdownMenuLabel>Sort</DropdownMenuLabel>
        <DropdownMenuRadioGroup value={prefs.sort} onValueChange={(v) => onChange({ sort: v as NoteSort })}>
          <DropdownMenuRadioItem value="custom">My order (drag to arrange)</DropdownMenuRadioItem>
          <DropdownMenuRadioItem value="edited">Last edited</DropdownMenuRadioItem>
          <DropdownMenuRadioItem value="created">Date created</DropdownMenuRadioItem>
          <DropdownMenuRadioItem value="title">Title (A–Z)</DropdownMenuRadioItem>
        </DropdownMenuRadioGroup>
        <DropdownMenuSeparator />
        <DropdownMenuLabel>Size</DropdownMenuLabel>
        <DropdownMenuRadioGroup value={prefs.size} onValueChange={(v) => onChange({ size: v as NoteSize })}>
          <DropdownMenuRadioItem value="s">Compact</DropdownMenuRadioItem>
          <DropdownMenuRadioItem value="m">Comfortable</DropdownMenuRadioItem>
          <DropdownMenuRadioItem value="l">Large</DropdownMenuRadioItem>
        </DropdownMenuRadioGroup>
        <DropdownMenuSeparator />
        <DropdownMenuCheckboxItem checked={prefs.preview} onCheckedChange={(on) => onChange({ preview: on === true })} onSelect={(e) => e.preventDefault()}>
          Show note text
        </DropdownMenuCheckboxItem>
        <DropdownMenuCheckboxItem checked={prefs.pinnedFirst} onCheckedChange={(on) => onChange({ pinnedFirst: on === true })} onSelect={(e) => e.preventDefault()}>
          Pinned notes on top
        </DropdownMenuCheckboxItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

const CARD_WIDTH: Record<NoteSize, string> = { s: "12rem", m: "15rem", l: "21rem" };
const PREVIEW_LINES: Record<NoteSize, string> = { s: "line-clamp-3", m: "line-clamp-8", l: "line-clamp-[16]" };

function NoteGrid({ notes, labels, prefs, onOpen }: { notes: tn.TnNote[]; labels: tn.TnLabel[]; prefs: NoteViewPrefs; onOpen: (id: string) => void }) {
  // Drag a note onto another to put it there (before or after it, by which half you drop on).
  const [dragId, setDragId] = useState<string | null>(null);
  const [mark, setMark] = useState<{ id: string; after: boolean } | null>(null);
  const list = prefs.layout === "list";
  // In masonry the reading order runs down each column, so dropping beside a card would be confusing there.
  const canDrag = prefs.sort === "custom" && prefs.layout !== "masonry";

  function drop(target: tn.TnNote, after: boolean) {
    const moving = notes.find((n) => n.id === dragId);
    setDragId(null);
    setMark(null);
    if (!moving || moving.id === target.id) return;
    const rest = notes.filter((n) => n.id !== moving.id);
    const i = rest.findIndex((n) => n.id === target.id) + (after ? 1 : 0);
    tn.moveNote(moving, rest[i - 1] ?? null, rest[i] ?? null);
  }

  if (notes.length === 0) return null;

  const container = list
    ? "border-border bg-card mb-3 divide-y divide-border overflow-hidden rounded-xl border"
    : prefs.layout === "masonry"
      ? "mb-3 gap-3"
      : "grid items-start gap-3 pb-3";
  const style = list
    ? undefined
    : prefs.layout === "masonry"
      ? { columnWidth: CARD_WIDTH[prefs.size] }
      : { gridTemplateColumns: `repeat(auto-fill, minmax(${CARD_WIDTH[prefs.size]}, 1fr))` };

  return (
    <div className={container} style={style}>
      {notes.map((n) => {
        const [first, ...rest] = n.text.split("\n");
        const body = rest.join("\n").trim();
        const marked = mark?.id === n.id;
        const chips = n.labels.map((id) => labels.find((l) => l.id === id)).filter(Boolean) as tn.TnLabel[];
        const dragProps = canDrag
          ? {
              draggable: true,
              onDragStart: (e: React.DragEvent) => {
                e.dataTransfer.effectAllowed = "move";
                e.dataTransfer.setData("application/x-post-note", n.id);
                setDragId(n.id);
              },
              onDragEnd: () => {
                setDragId(null);
                setMark(null);
              },
              onDragOver: (e: React.DragEvent<HTMLDivElement>) => {
                if (!dragId || dragId === n.id) return;
                e.preventDefault();
                e.dataTransfer.dropEffect = "move";
                const r = e.currentTarget.getBoundingClientRect();
                const after = list ? e.clientY > r.top + r.height / 2 : e.clientX > r.left + r.width / 2;
                if (mark?.id !== n.id || mark.after !== after) setMark({ id: n.id, after });
              },
              onDragLeave: (e: React.DragEvent<HTMLDivElement>) => {
                if (marked && !e.currentTarget.contains(e.relatedTarget as Node)) setMark(null);
              },
              onDrop: (e: React.DragEvent) => {
                e.preventDefault();
                drop(n, mark?.id === n.id ? mark.after : false);
              },
            }
          : {};
        const marker = marked && (
          <span
            className={cn(
              "bg-primary absolute z-10 rounded-full",
              list ? "right-2 left-2 h-0.5" : "top-0 bottom-0 w-1",
              list ? (mark!.after ? "-bottom-px" : "-top-px") : mark!.after ? "-right-2" : "-left-2",
            )}
          />
        );
        const icons = (
          <>
            {n.pinned && <Pin className="text-primary size-4 shrink-0" />}
            {n.sp === "fam" && <Users className="text-muted-foreground size-4 shrink-0" />}
            {tn.open.owns(n.sp) && <Cloud className="text-muted-foreground size-4 shrink-0" />}
            {canDrag && <GripVertical className="text-muted-foreground size-4 shrink-0 cursor-grab opacity-0 transition-opacity group-hover:opacity-100" aria-hidden />}
          </>
        );

        if (list) {
          return (
            <div key={n.id} {...dragProps} className={cn("group relative", dragId === n.id && "opacity-40")}>
              {marker}
              <button type="button" onClick={() => onOpen(n.id)}
                className={cn("hover:bg-accent flex w-full items-center gap-3 px-4 text-left", prefs.size === "s" ? "py-1.5" : prefs.size === "l" ? "py-3.5" : "py-2.5")}>
                <span className="flex min-w-0 flex-1 items-baseline gap-3">
                  <span className={cn("shrink-0 truncate font-medium", prefs.size === "l" ? "max-w-[60%] text-[15px]" : "max-w-[50%] text-sm")}>{first || "Untitled"}</span>
                  {prefs.preview && body && <span className="text-muted-foreground min-w-0 truncate text-sm">{body.replace(/\s+/g, " ")}</span>}
                </span>
                {chips.length > 0 && <span className="hidden shrink-0 gap-1 sm:flex">{chips.slice(0, 3).map((l) => <LabelChip key={l.id} label={l} />)}</span>}
                <span className="text-muted-foreground w-24 shrink-0 text-right text-xs tabular-nums">{shortDate(prefs.sort === "created" ? n.created : n.updated)}</span>
                <span className="flex w-14 shrink-0 justify-end gap-1">{icons}</span>
              </button>
            </div>
          );
        }

        return (
          <div key={n.id} {...dragProps} className={cn("group relative", prefs.layout === "masonry" && "mb-3 break-inside-avoid", dragId === n.id && "opacity-40")}>
            {marker}
            <button type="button" onClick={() => onOpen(n.id)}
              className={cn("bg-card border-border hover:shadow-md block w-full rounded-xl border text-left transition-shadow", prefs.size === "s" ? "px-3 py-2" : prefs.size === "l" ? "px-5 py-4" : "px-4 py-3")}>
              <div className="flex items-start gap-2">
                <p className={cn("line-clamp-2 flex-1 leading-snug font-medium", prefs.size === "s" ? "text-sm" : prefs.size === "l" ? "text-base" : "text-[15px]")}>{first || "Untitled"}</p>
                {icons}
              </div>
              {prefs.preview && body && <p className={cn("text-muted-foreground mt-1.5 text-sm leading-snug break-words whitespace-pre-line", PREVIEW_LINES[prefs.size])}>{body}</p>}
              {chips.length > 0 && (
                <div className="mt-2 flex flex-wrap gap-1">
                  {chips.map((l) => <LabelChip key={l.id} label={l} />)}
                </div>
              )}
            </button>
          </div>
        );
      })}
    </div>
  );
}

function shortDate(ts: number): string {
  if (!ts) return "";
  const d = new Date(ts);
  const today = new Date();
  return d.toDateString() === today.toDateString()
    ? d.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })
    : d.toLocaleDateString([], { month: "short", day: "numeric", year: d.getFullYear() === today.getFullYear() ? undefined : "numeric" });
}

function NoteEditor({ note, labels, onClose }: { note: tn.TnNote; labels: tn.TnLabel[]; onClose: () => void }) {
  const [text, setText] = useState(note.text);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const latest = useRef(note);
  latest.current = note;

  // Autosave once typing stops, like the web app.
  useEffect(() => {
    if (text === latest.current.text) return;
    clearTimeout(timer.current);
    timer.current = setTimeout(() => tn.editNote(latest.current, text), 600);
    return () => clearTimeout(timer.current);
  }, [text]);

  function close() {
    clearTimeout(timer.current);
    if (text !== latest.current.text) tn.editNote(latest.current, text);
    onClose();
  }

  const edited = new Date(note.updated).toLocaleString([], { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });

  return (
    <Dialog open onOpenChange={(o) => !o && close()}>
      <DialogContent
        showCloseButton={false}
        className="flex h-[min(52rem,calc(100vh-6rem))] w-[min(56rem,calc(100vw-6rem))] max-w-none flex-col gap-0 overflow-hidden rounded-2xl p-0 sm:max-w-none"
        onKeyDown={(e) => {
          if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
            e.preventDefault();
            close();
          }
        }}
      >
        <DialogHeader className="border-border flex shrink-0 flex-row items-center gap-1 space-y-0 border-b py-2 pr-2 pl-5">
          <DialogTitle className="flex min-w-0 flex-1 items-center gap-2 text-sm font-medium">
            {note.sp === "fam" ? <Users className="text-muted-foreground size-4" /> : <NotebookPen className="text-muted-foreground size-4" />}
            <span>{note.sp === "fam" ? "Family note" : "Note"}</span>
            <span className="text-muted-foreground truncate text-xs font-normal">· Edited {edited}</span>
          </DialogTitle>
          <Button variant="ghost" size="icon" aria-label={note.pinned ? "Unpin" : "Pin"} title={note.pinned ? "Unpin" : "Pin"}
            className={cn(note.pinned && "text-primary")} onClick={() => tn.setPinned(note, !note.pinned)}>
            {note.pinned ? <PinOff className="size-4" /> : <Pin className="size-4" />}
          </Button>
          <DropdownMenu>
            <DropdownMenuTrigger asChild><Button variant="ghost" size="icon" aria-label="Labels" title="Labels"><Tag className="size-4" /></Button></DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              {labels.length === 0 && <DropdownMenuItem disabled>No labels yet</DropdownMenuItem>}
              {labels.map((l) => (
                <DropdownMenuCheckboxItem key={l.id} checked={note.labels.includes(l.id)}
                  onCheckedChange={(on) => tn.setNoteLabel(note, l.id, on === true)} onSelect={(e) => e.preventDefault()}>
                  {l.name}
                </DropdownMenuCheckboxItem>
              ))}
            </DropdownMenuContent>
          </DropdownMenu>
          <Button variant="ghost" size="icon" aria-label="Delete" title="Delete" onClick={() => { clearTimeout(timer.current); tn.deleteNote(note); onClose(); toast("Note deleted"); }}>
            <Trash2 className="size-4" />
          </Button>
          <div className="bg-border mx-1 h-5 w-px" />
          <Button size="sm" onClick={close}>Done</Button>
          <Button variant="ghost" size="icon" aria-label="Close" title="Close" onClick={close}><X className="size-4" /></Button>
        </DialogHeader>
        <Textarea
          autoFocus
          value={text}
          onChange={(e) => setText(e.target.value)}
          placeholder="Note"
          className="min-h-0 flex-1 resize-none overflow-y-auto rounded-none border-0 px-6 py-5 text-[15px] leading-relaxed shadow-none focus-visible:ring-0"
        />
        <div className="border-border flex shrink-0 flex-wrap items-center gap-1.5 border-t px-5 py-2.5">
          {note.labels.length > 0
            ? note.labels.map((id) => labels.find((l) => l.id === id)).filter(Boolean).map((l) => <LabelChip key={l!.id} label={l!} />)
            : <span className="text-muted-foreground text-xs">No labels</span>}
          <div className="flex-1" />
          <span className="text-muted-foreground text-xs">Saved as you type · Ctrl+Enter to close</span>
        </div>
      </DialogContent>
    </Dialog>
  );
}

// ── Reminders ──

function RemindersView({ view, lists }: { view: Exclude<View, { kind: "notes" }>; lists: tn.TnList[] }) {
  const [showDone, setShowDone] = useState(false);
  const [open, setOpen] = useState<string | null>(null);
  const all = tn.items();
  const list = view.kind === "list" ? lists.find((l) => l.id === view.id) : undefined;
  const endOfToday = useMemo(() => { const d = new Date(); d.setHours(23, 59, 59, 999); return d.getTime(); }, []);

  let shown: tn.TnItem[];
  let title: string;
  if (view.kind === "today") { title = "Today"; shown = all.filter((i) => !i.done && i.due !== null && i.due <= endOfToday); }
  else if (view.kind === "scheduled") { title = "Scheduled"; shown = all.filter((i) => !i.done && i.due !== null); }
  else { title = list?.name ?? "Reminders"; shown = all.filter((i) => i.listId === view.id && (showDone || !i.done)); }
  shown = [...shown].sort((a, b) => Number(a.done) - Number(b.done) || (a.due ?? Infinity) - (b.due ?? Infinity) || a.pos - b.pos);
  const doneCount = list ? all.filter((i) => i.listId === list.id && i.done).length : 0;
  const current = all.find((i) => i.id === open) ?? null;

  return (
    <div className="flex h-full flex-col">
      <Toolbar title={title}>
        {list && (
          <DropdownMenu>
            <DropdownMenuTrigger asChild><Button variant="outline" className="rounded-full">List</Button></DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              <DropdownMenuCheckboxItem checked={showDone} onCheckedChange={(v) => setShowDone(v === true)}>Show completed ({doneCount})</DropdownMenuCheckboxItem>
              <DropdownMenuItem disabled={!doneCount} onSelect={() => tn.clearCompleted(list)}>Clear completed</DropdownMenuItem>
              <DropdownMenuSeparator />
              <DropdownMenuItem onSelect={() => { const n = prompt("Rename list", list.name); if (n?.trim()) tn.renameList(list, n.trim()); }}>Rename…</DropdownMenuItem>
              <DropdownMenuItem className="text-destructive" onSelect={() => { if (confirm(`Delete “${list.name}” and its reminders?`)) tn.deleteList(list); }}>Delete list</DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        )}
      </Toolbar>
      <div className="flex-1 overflow-y-auto px-6 pb-8">
        {list && <AddRow big placeholder="Add a reminder" onAdd={(t) => tn.addItem(list, t)} />}
        {view.kind !== "list" && lists.length === 0 && <p className="text-muted-foreground mt-16 text-center text-sm">Make a list on the left to add reminders.</p>}
        <ul className="mt-2 flex flex-col">
          {shown.map((i) => {
            const overdue = !i.done && i.due !== null && i.due < Date.now();
            return (
              <li key={i.id} className="border-border hover:bg-muted flex items-start gap-3 rounded-xl border-b px-2 py-3 last:border-b-0">
                <Checkbox className="mt-0.5 size-5 rounded-full" checked={i.done} onCheckedChange={(v) => tn.setDone(i, v === true)} aria-label="Done" />
                <button type="button" className="min-w-0 flex-1 text-left" onClick={() => setOpen(i.id)}>
                  <p className={cn("truncate", i.done && "text-muted-foreground line-through")}>
                    {i.priority > 0 && <span className="text-primary mr-1 font-semibold">{"!".repeat(i.priority)}</span>}{i.title}
                  </p>
                  {(i.due !== null || i.notes || view.kind !== "list") && (
                    <p className={cn("text-muted-foreground truncate text-xs", overdue && "text-destructive")}>
                      {[i.due !== null ? dueText(i.due) : "", i.repeat !== "never" ? `Repeats ${i.repeat}` : "",
                        view.kind !== "list" ? lists.find((l) => l.id === i.listId)?.name ?? "" : "", i.notes.split("\n")[0]].filter(Boolean).join(" · ")}
                    </p>
                  )}
                </button>
              </li>
            );
          })}
        </ul>
      </div>
      {current && <ReminderEditor item={current} lists={lists.filter((l) => l.sp === current.sp)} onClose={() => setOpen(null)} />}
    </div>
  );
}

function ReminderEditor({ item, lists, onClose }: { item: tn.TnItem; lists: tn.TnList[]; onClose: () => void }) {
  const [title, setTitle] = useState(item.title);
  const [notes, setNotes] = useState(item.notes);
  const [due, setDue] = useState(toLocalInput(item.due));

  function save() {
    const d = due ? new Date(due).getTime() : null;
    const patch: Parameters<typeof tn.editItem>[1] = {};
    if (title.trim() && title !== item.title) patch.title = title.trim();
    if (notes !== item.notes) patch.notes = notes;
    if (d !== item.due) patch.due = d;
    if (Object.keys(patch).length) tn.editItem(item, patch);
    onClose();
  }

  return (
    <Dialog open onOpenChange={(o) => !o && save()}>
      <DialogContent className="max-w-lg rounded-2xl">
        <DialogHeader><DialogTitle className="text-base">Reminder</DialogTitle></DialogHeader>
        <div className="flex flex-col gap-3">
          <Input value={title} onChange={(e) => setTitle(e.target.value)} className="text-base" />
          <Textarea value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="Notes" className="min-h-24" />
          <label className="flex items-center gap-3 text-sm">
            <CalendarClock className="text-muted-foreground size-4" />
            <input type="datetime-local" value={due} onChange={(e) => setDue(e.target.value)}
              className="border-input bg-background flex-1 rounded-md border px-3 py-2" />
            {due && <Button variant="ghost" size="sm" onClick={() => setDue("")}>Clear</Button>}
          </label>
          <div className="flex flex-wrap items-center gap-2 text-sm">
            <span className="text-muted-foreground w-16">Repeat</span>
            {tn.REPEATS.map((r) => (
              <Button key={r} size="sm" variant={item.repeat === r ? "default" : "outline"} className="rounded-full capitalize"
                disabled={!due && r !== "never"} onClick={() => tn.editItem(item, { repeat: r })}>{r}</Button>
            ))}
          </div>
          <div className="flex flex-wrap items-center gap-2 text-sm">
            <span className="text-muted-foreground w-16">Priority</span>
            {["None", "Low", "Medium", "High"].map((p, n) => (
              <Button key={p} size="sm" variant={item.priority === n ? "default" : "outline"} className="rounded-full" onClick={() => tn.editItem(item, { priority: n })}>{p}</Button>
            ))}
          </div>
          {lists.length > 1 && (
            <div className="flex flex-wrap items-center gap-2 text-sm">
              <span className="text-muted-foreground w-16">List</span>
              {lists.map((l) => (
                <Button key={l.id} size="sm" variant={item.listId === l.id ? "default" : "outline"} className="rounded-full" onClick={() => tn.editItem(item, { listId: l.id })}>{l.name}</Button>
              ))}
            </div>
          )}
        </div>
        <DialogFooter className="flex-row items-center sm:justify-between">
          <Button variant="ghost" className="text-destructive" onClick={() => { tn.deleteItem(item); onClose(); }}><Trash2 className="size-4" />Delete</Button>
          <Button onClick={save}><Check className="size-4" />Done</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

// ── Small pieces ──

function Centered({ children }: { children: React.ReactNode }) {
  return <div className="flex h-full items-center justify-center p-6 [--wails-draggable:drag]"><div className="[--wails-draggable:no-drag] contents">{children}</div></div>;
}

function Toolbar({ title, children }: { title: string; children?: React.ReactNode }) {
  return (
    <div className="titlebar flex h-14 shrink-0 items-center gap-3 px-6">
      <h2 className="flex-1 truncate text-xl font-semibold tracking-tight">{title}</h2>
      {children}
    </div>
  );
}

function Heading({ children }: { children: React.ReactNode }) {
  return <p className="text-muted-foreground mt-4 mb-1 px-3 text-xs font-medium tracking-wide uppercase">{children}</p>;
}

function SectionLabel({ children }: { children: React.ReactNode }) {
  return <p className="text-muted-foreground mt-3 mb-2 text-[11px] font-medium tracking-wider uppercase">{children}</p>;
}

function NavItem({ icon: Icon, color, active, onClick, children }: {
  icon: typeof Tag; color?: string; active: boolean; onClick: () => void; children: React.ReactNode;
}) {
  return (
    <button type="button" onClick={onClick}
      className={cn("flex w-full items-center gap-3 rounded-full px-3 py-1.5 text-left transition-colors",
        active ? "bg-brand-soft text-brand-strong font-medium" : "hover:bg-muted")}>
      <Icon className="size-4 shrink-0" style={color ? { color } : undefined} />
      <span className="truncate">{children}</span>
    </button>
  );
}

function LabelChip({ label }: { label: tn.TnLabel }) {
  const c = labelColor(label.id);
  return <span className="rounded-full px-2 py-0.5 text-xs font-medium" style={{ color: c, backgroundColor: `${c}1f` }}>{label.name}</span>;
}

function AddRow({ placeholder, onAdd, big }: { placeholder: string; onAdd: (text: string) => void; big?: boolean }) {
  const [text, setText] = useState("");
  return (
    <form className={cn("flex items-center gap-2", big ? "bg-secondary mt-1 rounded-2xl px-4 py-1" : "px-3 py-1")}
      onSubmit={(e) => { e.preventDefault(); if (text.trim()) { onAdd(text.trim()); setText(""); } }}>
      <Plus className="text-muted-foreground size-4 shrink-0" />
      <input value={text} onChange={(e) => setText(e.target.value)} placeholder={placeholder}
        className={cn("placeholder:text-muted-foreground min-w-0 flex-1 bg-transparent outline-none", big ? "py-2 text-base" : "py-1 text-sm")} />
    </form>
  );
}


// ── Connections: CalDAV, other CalDAV accounts, import and export (lib/tn-open.ts) ──

function ConnectionsButton({ origin, email }: { origin: string; email: string }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button variant="ghost" size="icon" aria-label="Connections, import and export" title="Connections, import and export" onClick={() => setOpen(true)}>
        <Cloud className="size-4" />
      </Button>
      {open && <ConnectionsDialog origin={origin} email={email} onClose={() => setOpen(false)} />}
    </>
  );
}

async function saveFile(name: string, data: Uint8Array | string, type: string) {
  const blob = new Blob([data as BlobPart], { type });
  const w = window as unknown as { showSaveFilePicker?: (o: unknown) => Promise<{ createWritable: () => Promise<{ write: (b: Blob) => Promise<void>; close: () => Promise<void> }> }> };
  if (w.showSaveFilePicker) {
    try {
      const h = await w.showSaveFilePicker({ suggestedName: name });
      const out = await h.createWritable(); await out.write(blob); await out.close();
      return true;
    } catch (e) { if ((e as Error).name === "AbortError") return false; }
  }
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob); a.download = name; a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 30_000);
  return true;
}

function ConnectionsDialog({ origin, email, onClose }: { origin: string; email: string; onClose: () => void }) {
  const st = tn.useTasksNotes();
  void st.version;
  const [adding, setAdding] = useState(false);
  const [form, setForm] = useState({ label: "", server: "https://", user: "", password: "" });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [imported, setImported] = useState<tn.open.Imported | null>(null);
  const [notesSpace, setNotesSpace] = useState("my");
  const [target, setTarget] = useState<string>("");
  const fileRef = useRef<HTMLInputElement>(null);
  const accounts = tn.open.all();
  const day = new Date().toISOString().slice(0, 10);
  const spaces = ["my", ...tn.otherSpaces()];
  const davUrl = origin ? `${origin.replace(/\/+$/, "")}/dav/` : "";

  async function add() {
    setBusy(true); setError("");
    try {
      const sp = await tn.open.add(form.label, form.server, form.user, form.password);
      setForm({ label: "", server: "https://", user: "", password: "" }); setAdding(false);
      await tn.open.sync(sp).catch(() => {});
      toast.success("Added. Its lists are in the sidebar.");
    } catch (e) { setError((e as Error).message); } finally { setBusy(false); }
  }

  async function pick(files: FileList | null) {
    if (!files?.length) return;
    try {
      const read = await tn.open.readFiles(await Promise.all([...files].map(async (f) => ({ name: f.name, data: new Uint8Array(await f.arrayBuffer()) }))));
      if (!read.reminders.length && !read.notes.length) { toast.error("Nothing to import in that file"); return; }
      setImported(read);
      setTarget(tn.lists().find((l) => l.sp === "my")?.id ?? "");
    } catch (e) { toast.error(`Couldn't read the file: ${(e as Error).message}`); }
  }

  function doImport() {
    if (!imported) return;
    const l = tn.lists().find((x) => x.id === target) ?? null;
    const r = tn.open.importInto(imported, (id) => tn.lists().find((x) => x.id === id)?.sp ?? null, l ? { sp: l.sp, id: l.id } : null, notesSpace);
    setImported(null);
    toast.success([r.reminders ? `${r.reminders} reminders` : "", r.notes ? `${r.notes} notes` : ""].filter(Boolean).join(" and ") + " imported");
    // Saved like any edit.
    if (r.reminders) tn.markChanged(l?.sp ?? "my", "reminders");
    if (r.notes) tn.markChanged(notesSpace, "notes");
  }

  const copy = (text: string) => { void navigator.clipboard.writeText(text); toast.success("Copied"); };

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-h-[85vh] overflow-y-auto sm:max-w-xl">
        <DialogHeader><DialogTitle>Connections</DialogTitle></DialogHeader>

        <section className="space-y-2">
          <h3 className="text-sm font-semibold">Use Tasks & Notes in other apps</h3>
          <p className="text-muted-foreground text-sm">Mailflare serves your reminders lists as task lists and your notes as journals over CalDAV, so Tasks.org, jtx Board, Thunderbird, Apple Reminders and other apps sync them both ways. Add a CalDAV account there with these details and an app password.</p>
          {davUrl && <div className="flex items-center gap-2 text-sm"><span className="text-muted-foreground w-20">Server</span><code className="bg-muted flex-1 truncate rounded px-2 py-1">{davUrl}</code><Button size="sm" variant="outline" onClick={() => copy(davUrl)}>Copy</Button></div>}
          {email && <div className="flex items-center gap-2 text-sm"><span className="text-muted-foreground w-20">User name</span><code className="bg-muted flex-1 truncate rounded px-2 py-1">{email}</code><Button size="sm" variant="outline" onClick={() => copy(email)}>Copy</Button></div>}
          {origin && <Button size="sm" variant="outline" onClick={() => openExternal(`${origin.replace(/\/+$/, "")}/settings/app-passwords`)}><ExternalLink className="size-3.5" /> Make an app password</Button>}
        </section>

        <section className="space-y-2 border-t pt-4">
          <h3 className="text-sm font-semibold">Other CalDAV accounts</h3>
          <p className="text-muted-foreground text-sm">Task lists and journals from Nextcloud, Fastmail, iCloud, Radicale or any CalDAV server, next to yours. Mailflare relays the requests; the password stays on this PC.</p>
          {accounts.map((a) => (
            <div key={a.id} className="flex items-center gap-2 rounded-md border px-3 py-2 text-sm">
              <Cloud className="text-muted-foreground size-4" />
              <div className="min-w-0 flex-1">
                <div className="truncate font-medium">{a.label}</div>
                <div className={cn("truncate text-xs", a.problem ? "text-destructive" : "text-muted-foreground")}>
                  {a.problem ?? `${a.colls.filter((c) => c.comp === "VTODO").length} lists, ${a.colls.filter((c) => c.comp === "VJOURNAL").length} journals · ${a.lastSync ? `synced ${new Date(a.lastSync).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}` : "not synced yet"}`}
                </div>
              </div>
              <Button size="sm" variant="ghost" onClick={() => void tn.open.sync("d-" + a.id).then(() => toast.success("Synced"), (e) => toast.error((e as Error).message))}>Sync</Button>
              <Button size="sm" variant="ghost" onClick={() => { tn.open.remove("d-" + a.id); tn.forgetSpace("d-" + a.id); }}>Remove</Button>
            </div>
          ))}
          {adding ? (
            <div className="space-y-2 rounded-md border p-3">
              <div className="flex flex-wrap gap-1">
                {[["Nextcloud", "https://"], ["Fastmail", "https://caldav.fastmail.com"], ["iCloud", "https://caldav.icloud.com"], ["Other", "https://"]].map(([n, u]) => (
                  <Button key={n} size="sm" variant="outline" onClick={() => setForm((f) => ({ ...f, label: n === "Other" ? f.label : n, server: u }))}>{n}</Button>
                ))}
              </div>
              <Input placeholder="Name" value={form.label} onChange={(e) => setForm({ ...form, label: e.target.value })} />
              <Input placeholder="Server (https://…)" value={form.server} onChange={(e) => setForm({ ...form, server: e.target.value })} />
              <Input placeholder="User name" value={form.user} onChange={(e) => setForm({ ...form, user: e.target.value })} />
              <Input type="password" placeholder="Password (or app password)" value={form.password} onChange={(e) => setForm({ ...form, password: e.target.value })} />
              {error && <p className="text-destructive text-sm">{error}</p>}
              <div className="flex justify-end gap-2">
                <Button size="sm" variant="ghost" onClick={() => setAdding(false)}>Cancel</Button>
                <Button size="sm" disabled={busy || form.server.length < 9 || !form.password} onClick={() => void add()}>{busy ? <Loader2 className="size-4 animate-spin" /> : "Add"}</Button>
              </div>
            </div>
          ) : <Button size="sm" variant="outline" onClick={() => setAdding(true)}><Plus className="size-4" /> Add a CalDAV account</Button>}
        </section>

        <section className="space-y-2 border-t pt-4">
          <h3 className="text-sm font-semibold">Import and export</h3>
          <div className="flex flex-wrap gap-2">
            <Button size="sm" variant="outline" onClick={() => { const r = tn.open.exportReminders(spaces, tn.spaceLabel); void saveFile(`Reminders ${day}.ics`, r.text, "text/calendar").then((ok) => ok && toast.success(`Exported ${r.count} reminders`)); }}>Export reminders (.ics)</Button>
            <Button size="sm" variant="outline" onClick={() => { const r = tn.open.exportMarkdown(spaces, tn.spaceLabel); void saveFile(`Notes ${day}.zip`, r.data, "application/zip").then((ok) => ok && toast.success(`Exported ${r.count} notes`)); }}>Export notes (Markdown)</Button>
            <Button size="sm" variant="outline" onClick={() => { const r = tn.open.exportNotesIcs(spaces); void saveFile(`Notes ${day}.ics`, r.text, "text/calendar").then((ok) => ok && toast.success(`Exported ${r.count} notes`)); }}>Export notes (.ics)</Button>
            <Button size="sm" variant="outline" onClick={() => fileRef.current?.click()}>Import…</Button>
            <input ref={fileRef} type="file" multiple accept=".ics,.md,.markdown,.txt,.zip" className="hidden" onChange={(e) => { void pick(e.target.files); e.target.value = ""; }} />
          </div>
          {imported && (
            <div className="space-y-2 rounded-md border p-3 text-sm">
              {imported.reminders.length > 0 && (
                <div className="space-y-1">
                  <div className="font-medium">{imported.reminders.length} reminders</div>
                  <div className="text-muted-foreground text-xs">Lists named in the file are used (made when missing); the rest go to:</div>
                  <select className="bg-background w-full rounded border px-2 py-1" value={target} onChange={(e) => setTarget(e.target.value)}>
                    {tn.lists().map((l) => <option key={l.id} value={l.id}>{l.name}{tn.spaceLabel(l.sp) ? ` · ${tn.spaceLabel(l.sp)}` : ""}</option>)}
                    <option value="">A new list</option>
                  </select>
                </div>
              )}
              {imported.notes.length > 0 && (
                <div className="space-y-1">
                  <div className="font-medium">{imported.notes.length} notes</div>
                  {spaces.length > 1 && (
                    <select className="bg-background w-full rounded border px-2 py-1" value={notesSpace} onChange={(e) => setNotesSpace(e.target.value)}>
                      {spaces.map((sp) => <option key={sp} value={sp}>{tn.spaceLabel(sp) ?? "Mine"}</option>)}
                    </select>
                  )}
                </div>
              )}
              <div className="flex justify-end gap-2">
                <Button size="sm" variant="ghost" onClick={() => setImported(null)}>Cancel</Button>
                <Button size="sm" onClick={doImport}>Import</Button>
              </div>
            </div>
          )}
        </section>
        <DialogFooter><Button variant="outline" onClick={onClose}>Done</Button></DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
