"use client";

// Post for Windows: Tasks & Notes, natively, on the same Mailflare Drive data as the web app, Post Calendar and
// the Pebble app (lib/tasks-notes.ts). Notes with labels and pins; Reminders with lists, due dates and repeats.

import { useEffect, useMemo, useRef, useState } from "react";
import {
  Bell, CalendarClock, Check, ExternalLink, Loader2, Lock, NotebookPen, Pin, PinOff, Plus, RefreshCw, Search,
  ShieldCheck, Sun, Tag, Trash2, Users,
} from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import {
  DropdownMenu, DropdownMenuCheckboxItem, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger,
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
        <div className="flex h-14 shrink-0 items-center gap-2 px-4 [--wails-draggable:drag]">
          <NotebookPen className="text-primary size-5" />
          <h1 className="flex-1 font-semibold">Tasks & Notes</h1>
          <Button variant="ghost" size="icon" className="[--wails-draggable:no-drag]" aria-label="Sync" onClick={() => void tn.sync()}>
            <RefreshCw className={cn("size-4", st.syncing && "animate-spin")} />
          </Button>
        </div>
        <nav className="flex-1 overflow-y-auto px-2 pb-4 text-sm">
          <Heading>Notes</Heading>
          <NavItem icon={NotebookPen} active={view.kind === "notes" && view.scope === "all" && !view.label} onClick={() => setView({ kind: "notes", scope: "all" })}>All notes</NavItem>
          {st.hasFamily && (
            <>
              <NavItem icon={Lock} active={view.kind === "notes" && view.scope === "my" && !view.label} onClick={() => setView({ kind: "notes", scope: "my" })}>My notes</NavItem>
              <NavItem icon={Users} active={view.kind === "notes" && view.scope === "fam" && !view.label} onClick={() => setView({ kind: "notes", scope: "fam" })}>Family notes</NavItem>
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
            <NavItem key={l.id} icon={l.sp === "fam" ? Users : Bell} active={view.kind === "list" && view.id === l.id}
              onClick={() => setView({ kind: "list", sp: l.sp, id: l.id })}>{l.name}</NavItem>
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

function DriveSignIn({ email, onDone }: { email: string; onDone: () => void }) {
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
        <h1 className="text-center text-2xl font-semibold tracking-tight">Tasks & Notes</h1>
        <p className="text-muted-foreground text-center text-sm">
          Your notes and reminders live in Mailflare Drive. Sign in once to reach them; Mailflare keeps you signed in for 30 days.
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

function NotesView({ view, labels }: { view: Extract<View, { kind: "notes" }>; labels: tn.TnLabel[] }) {
  const [q, setQ] = useState("");
  const [open, setOpen] = useState<string | null>(null);
  const all = tn.notes();
  const shown = all.filter((n) =>
    (view.scope === "all" || n.sp === view.scope) &&
    (!view.label || n.labels.includes(view.label)) &&
    (!q || n.text.toLowerCase().includes(q.toLowerCase())));
  const pinned = shown.filter((n) => n.pinned);
  const others = shown.filter((n) => !n.pinned);
  const title = view.label ? labels.find((l) => l.id === view.label)?.name ?? "Label" : view.scope === "my" ? "My notes" : view.scope === "fam" ? "Family notes" : "Notes";
  const current = all.find((n) => n.id === open) ?? null;

  function newNote() {
    const sp: tn.Space = view.scope === "fam" ? "fam" : "my";
    setOpen(tn.addNote(sp, "", view.label));
  }

  return (
    <div className="flex h-full flex-col">
      <Toolbar title={title}>
        <div className="relative w-72 [--wails-draggable:no-drag]">
          <Search className="text-muted-foreground absolute top-1/2 left-3 size-4 -translate-y-1/2" />
          <Input className="rounded-full pl-9" placeholder="Search notes" value={q} onChange={(e) => setQ(e.target.value)} />
        </div>
        <Button className="rounded-full [--wails-draggable:no-drag]" onClick={newNote}><Plus className="size-4" />New note</Button>
      </Toolbar>
      <div className="flex-1 overflow-y-auto px-6 pb-8">
        {shown.length === 0 && <p className="text-muted-foreground mt-16 text-center text-sm">{q ? "No notes match." : "No notes here yet."}</p>}
        {pinned.length > 0 && <SectionLabel>Pinned</SectionLabel>}
        <NoteGrid notes={pinned} labels={labels} onOpen={setOpen} />
        {pinned.length > 0 && others.length > 0 && <SectionLabel>Others</SectionLabel>}
        <NoteGrid notes={others} labels={labels} onOpen={setOpen} />
      </div>
      {current && <NoteEditor note={current} labels={labels.filter((l) => l.sp === current.sp)} onClose={() => {
        if (!current.text.trim()) tn.deleteNote(current);
        setOpen(null);
      }} />}
    </div>
  );
}

function NoteGrid({ notes, labels, onOpen }: { notes: tn.TnNote[]; labels: tn.TnLabel[]; onOpen: (id: string) => void }) {
  return (
    <div className="columns-1 gap-4 sm:columns-2 xl:columns-3 2xl:columns-4">
      {notes.map((n) => {
        const [first, ...rest] = n.text.split("\n");
        return (
          <button key={n.id} type="button" onClick={() => onOpen(n.id)}
            className="bg-card border-border hover:shadow-md mb-4 block w-full break-inside-avoid rounded-2xl border p-4 text-left transition-shadow">
            <div className="flex items-start gap-2">
              <p className="flex-1 font-medium">{first || "Untitled"}</p>
              {n.pinned && <Pin className="text-primary size-4 shrink-0" />}
              {n.sp === "fam" && <Users className="text-muted-foreground size-4 shrink-0" />}
            </div>
            {rest.join("\n").trim() && <p className="text-muted-foreground mt-1 line-clamp-6 text-sm whitespace-pre-wrap">{rest.join("\n").trim()}</p>}
            {n.labels.length > 0 && (
              <div className="mt-3 flex flex-wrap gap-1.5">
                {n.labels.map((id) => labels.find((l) => l.id === id)).filter(Boolean).map((l) => <LabelChip key={l!.id} label={l!} />)}
              </div>
            )}
          </button>
        );
      })}
    </div>
  );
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

  return (
    <Dialog open onOpenChange={(o) => !o && close()}>
      <DialogContent className="max-w-2xl rounded-2xl">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2 text-base">
            <span className="flex-1">{note.sp === "fam" ? "Family note" : "Note"}</span>
          </DialogTitle>
        </DialogHeader>
        <Textarea autoFocus value={text} onChange={(e) => setText(e.target.value)} placeholder="Note" className="min-h-72 resize-none border-0 text-base shadow-none focus-visible:ring-0" />
        {note.labels.length > 0 && (
          <div className="flex flex-wrap gap-1.5">
            {note.labels.map((id) => labels.find((l) => l.id === id)).filter(Boolean).map((l) => <LabelChip key={l!.id} label={l!} />)}
          </div>
        )}
        <DialogFooter className="flex-row items-center gap-1 sm:justify-start">
          <Button variant="ghost" size="icon" aria-label={note.pinned ? "Unpin" : "Pin"} onClick={() => tn.setPinned(note, !note.pinned)}>
            {note.pinned ? <PinOff className="size-4" /> : <Pin className="size-4" />}
          </Button>
          <DropdownMenu>
            <DropdownMenuTrigger asChild><Button variant="ghost" size="icon" aria-label="Labels"><Tag className="size-4" /></Button></DropdownMenuTrigger>
            <DropdownMenuContent align="start">
              {labels.length === 0 && <DropdownMenuItem disabled>No labels yet</DropdownMenuItem>}
              {labels.map((l) => (
                <DropdownMenuCheckboxItem key={l.id} checked={note.labels.includes(l.id)}
                  onCheckedChange={(on) => tn.setNoteLabel(note, l.id, on === true)} onSelect={(e) => e.preventDefault()}>
                  {l.name}
                </DropdownMenuCheckboxItem>
              ))}
            </DropdownMenuContent>
          </DropdownMenu>
          <Button variant="ghost" size="icon" aria-label="Delete" onClick={() => { tn.deleteNote(note); onClose(); toast("Note deleted"); }}>
            <Trash2 className="size-4" />
          </Button>
          <div className="flex-1" />
          <span className="text-muted-foreground text-xs">Edited {new Date(note.updated).toLocaleString([], { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })}</span>
          <Button onClick={close}>Done</Button>
        </DialogFooter>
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
            <DropdownMenuTrigger asChild><Button variant="outline" className="rounded-full [--wails-draggable:no-drag]">List</Button></DropdownMenuTrigger>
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
    <div className="flex h-16 shrink-0 items-center gap-3 px-6 [--wails-draggable:drag]">
      <h2 className="flex-1 truncate text-2xl font-semibold tracking-tight">{title}</h2>
      {children}
    </div>
  );
}

function Heading({ children }: { children: React.ReactNode }) {
  return <p className="text-muted-foreground mt-4 mb-1 px-3 text-xs font-medium tracking-wide uppercase">{children}</p>;
}

function SectionLabel({ children }: { children: React.ReactNode }) {
  return <p className="text-muted-foreground mt-2 mb-3 text-xs font-medium tracking-wide uppercase">{children}</p>;
}

function NavItem({ icon: Icon, color, active, onClick, children }: {
  icon: typeof Tag; color?: string; active: boolean; onClick: () => void; children: React.ReactNode;
}) {
  return (
    <button type="button" onClick={onClick}
      className={cn("flex w-full items-center gap-3 rounded-full px-3 py-2 text-left transition-colors",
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
