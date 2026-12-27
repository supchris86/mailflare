// Post for Windows: Tasks & Notes, natively. The same documents in Mailflare Drive as the web app, Post Calendar
// on the phone and the Pebble app ("Tasks & Notes/Notes.json" and "Reminders.json", plus the family's
// "Tasks & Notes (Family)" folder), merged the same way (item by item, newest edit wins, deletions kept 30 days as
// tombstones) and saved the same way (merge with Drive's latest, upload a new copy, remove the old ones).
// A copy stays on this PC, so everything works offline. Ported from Post Calendar's TnStore.kt.

import { useSyncExternalStore } from "react";
import { drive, DriveSignedOut } from "@/lib/mailflare";
import * as open from "@/lib/tn-open";

/** "my", "fam" (the family's shared folder), or "d-…" (another CalDAV account, see tn-open.ts). */
export type Space = string;
export type Kind = "notes" | "reminders";
type Obj = Record<string, unknown> & { id: string; updated?: number; deleted?: boolean };
type Doc = { v: number; notes?: Obj[]; labels?: Obj[]; lists?: Obj[]; items?: Obj[] } & Record<string, unknown>;

export const MY_FOLDER = "Tasks & Notes";
export const FAM_FOLDER = "Tasks & Notes (Family)";
const FILES: Record<Kind, string> = { notes: "Notes.json", reminders: "Reminders.json" };
const TOMBSTONE_MS = 30 * 86_400_000;
const CACHE_KEY = "post.tasks-notes.v1";
export const REPEATS = ["never", "daily", "weekly", "biweekly", "monthly", "yearly"] as const;

export interface TnNote { sp: Space; id: string; text: string; created: number; updated: number; labels: string[]; pinned: boolean; private: boolean; order: number | null }
export interface TnLabel { sp: Space; id: string; name: string }
export interface TnList { sp: Space; id: string; name: string; pos: number }
export interface TnItem {
  sp: Space; id: string; listId: string; title: string; notes: string; due: number | null; repeat: string;
  priority: number; done: boolean; doneAt: number | null; pos: number; created: number; updated: number;
}
export interface TnState { version: number; syncing: boolean; problem: string | null; signedOut: boolean; lastSync: number; hasFamily: boolean }

const now = () => Date.now();
export const uid = () => Array.from(crypto.getRandomValues(new Uint8Array(12)), (b) => b.toString(16).padStart(2, "0")).join("");
const empty = (kind: Kind): Doc => (kind === "notes" ? { v: 1, notes: [], labels: [] } : { v: 1, lists: [], items: [] });

let docs: Record<string, Doc> = {};
let spaces: Partial<Record<Space, string>> = {};
let dirty = new Set<string>();
let state: TnState = { version: 0, syncing: false, problem: null, signedOut: false, lastSync: 0, hasFamily: false };
const listeners = new Set<() => void>();

function load() {
  try {
    const raw = JSON.parse(localStorage.getItem(CACHE_KEY) ?? "null");
    if (raw) {
      docs = raw.docs ?? {};
      spaces = raw.spaces ?? {};
      dirty = new Set(raw.dirty ?? []);
      state = { ...state, lastSync: raw.lastSync ?? 0, hasFamily: !!spaces.fam };
    }
  } catch {
    // A damaged copy is replaced on the next sync.
  }
}
if (typeof window !== "undefined") {
  load();
  // Other CalDAV accounts and import/export (tn-open.ts) work on the same documents.
  open.init({
    relay: async (req) => JSON.parse(await drive.call("POST", "/api/post-tasks/caldav", req)),
    doc: (sp, kind) => doc(sp, kind),
    written: () => { persist(); bump(); },
    get: (k) => { try { return localStorage.getItem(k); } catch { return null; } },
    set: (k, v) => { try { localStorage.setItem(k, v); } catch { /* full */ } },
  });
}

function persist() {
  try {
    localStorage.setItem(CACHE_KEY, JSON.stringify({ docs, spaces, dirty: [...dirty], lastSync: state.lastSync }));
  } catch {
    // Storage full or unavailable: Drive still has everything.
  }
}

function bump(change: Partial<TnState> = {}) {
  state = { ...state, ...change, version: state.version + 1, hasFamily: !!spaces.fam };
  for (const l of listeners) l();
}

export function useTasksNotes(): TnState {
  return useSyncExternalStore(
    (l) => { listeners.add(l); return () => { listeners.delete(l); }; },
    () => state,
    () => state,
  );
}

/** Saves a space's document after a change made outside these functions (an import). */
export function markChanged(sp: Space, kind: Kind) { change(sp, kind, () => {}); }

/** Forgets a space's documents (another CalDAV account removed). */
export function forgetSpace(sp: Space) {
  delete docs[`${sp}:notes`]; delete docs[`${sp}:reminders`];
  dirty.delete(`${sp}:notes`); dirty.delete(`${sp}:reminders`);
  persist(); bump();
}

/** Forget this PC's copy (signing out of Drive). */
export function forgetLocal() {
  docs = {}; spaces = {}; dirty = new Set();
  try { localStorage.removeItem(CACHE_KEY); } catch { /* ignore */ }
  bump({ lastSync: 0, signedOut: true });
}

const doc = (sp: Space, kind: Kind): Doc => (docs[`${sp}:${kind}`] ??= empty(kind));
const arr = (d: Doc, coll: string): Obj[] => ((d[coll] as Obj[] | undefined) ??= []);

/** Merges `remote` into `local` as the web app does; unknown fields are kept as they are. */
export function merge(local: Doc, remote: Doc | null): Doc {
  if (!remote) return local;
  const cutoff = now() - TOMBSTONE_MS;
  for (const coll of ["notes", "labels", "lists", "items"]) {
    const r = remote[coll] as Obj[] | undefined;
    if (!Array.isArray(r)) continue;
    const l = arr(local, coll);
    const byId = new Map(l.map((o) => [o.id, o]));
    for (const ro of r) {
      if (!ro?.id) continue;
      const lo = byId.get(ro.id);
      if (!lo) { const copy = structuredClone(ro); l.push(copy); byId.set(ro.id, copy); }
      else if ((ro.updated ?? 0) > (lo.updated ?? 0)) {
        for (const k of Object.keys(lo)) if (!(k in ro)) delete lo[k];
        Object.assign(lo, structuredClone(ro));
      }
    }
    local[coll] = l.filter((o) => !(o.deleted && (o.updated ?? 0) < cutoff));
  }
  return local;
}

// ── Drive ──

interface DriveItem { id: string; name: string; kind: string; trashedAt?: string | null }
const enc = encodeURIComponent;

async function list(query = ""): Promise<DriveItem[]> {
  const j = JSON.parse((await drive.call("GET", `/api/drive/items${query}`)) || "{}");
  return ((j.items ?? []) as DriveItem[]).filter((i) => !i.trashedAt);
}

function pickFolder(items: DriveItem[], name: string) {
  return items.filter((i) => i.kind === "folder" && i.name === name).sort((a, b) => (a.id < b.id ? -1 : 1))[0];
}

async function setupSpaces() {
  const root = await list("");
  let mine = pickFolder(root, MY_FOLDER);
  if (!mine) {
    const j = JSON.parse(await drive.call("POST", "/api/drive/items", { name: MY_FOLDER, parentId: null }));
    mine = j.item;
  }
  spaces.my = mine.id;
  // The family folder is made and shared by the web app; Post uses it once it exists.
  try {
    const fam = pickFolder([...(await list("?view=shared")), ...root], FAM_FOLDER);
    if (fam) spaces.fam = fam.id;
  } catch { /* no shared view: just the person's own space */ }
}

async function readRemote(sp: Space, kind: Kind): Promise<{ doc: Doc; ids: string[] }> {
  const folder = spaces[sp];
  if (!folder) return { doc: empty(kind), ids: [] };
  const files = (await list(`?parent=${enc(folder)}`)).filter((f) => f.kind === "file" && f.name === FILES[kind]);
  const merged = empty(kind);
  for (const f of files) {
    try { merge(merged, JSON.parse(await drive.call("GET", `/api/drive/items/${enc(f.id)}/content`))); } catch { /* skip a bad copy */ }
  }
  return { doc: merged, ids: files.map((f) => f.id) };
}

async function upload(name: string, text: string, parentId: string): Promise<string> {
  const size = new TextEncoder().encode(text).length;
  const start = JSON.parse(await drive.call("POST", "/api/drive/upload", { name, size, contentType: "application/json", parentId }));
  if (start.complete) return start.item.id;
  await drive.call("PUT", `/api/drive/upload/${enc(start.id)}?part=1`, text, "application/octet-stream");
  return JSON.parse(await drive.call("POST", `/api/drive/upload/${enc(start.id)}`)).item.id;
}

async function remove(id: string) {
  try { await drive.call("PATCH", `/api/drive/items/${enc(id)}`, { trashed: true }); } catch { /* ignore */ }
  try { await drive.call("DELETE", `/api/drive/items/${enc(id)}`); } catch { /* ignore */ }
}

const spaceList = (): Space[] => [...(spaces.fam ? ["my", "fam"] : ["my"]), ...open.spaces()];

/** What a space is called next to "Mine": "Family", another CalDAV account's name, or null for yours. */
export function spaceLabel(sp: Space): string | null { return sp === "fam" ? "Family" : open.owns(sp) ? open.label(sp) : null; }
/** Spaces besides yours, in order. */
export function otherSpaces(): Space[] { return spaceList().filter((s) => s !== "my"); }
export { open };
let syncing: Promise<boolean> | null = null;
const saving = new Map<string, Promise<void>>();

function signedOut() {
  bump({ syncing: false, signedOut: true, problem: null });
}

/** Pulls everything from Drive (and pushes changes made offline). Safe to call often. */
export function sync(): Promise<boolean> {
  if (syncing) return syncing;
  syncing = (async () => {
    bump({ syncing: true });
    // Other CalDAV accounts don't need Mailflare Drive.
    await open.syncAll().catch(() => {});
    try {
      await setupSpaces(); // each time, so a family folder shared later is found
      for (const sp of spaceList().filter((x) => !open.owns(x))) for (const kind of ["notes", "reminders"] as Kind[]) {
        if (dirty.has(`${sp}:${kind}`)) { await save(sp, kind); continue; }
        const r = await readRemote(sp, kind);
        merge(doc(sp, kind), r.doc);
      }
      state.lastSync = now();
      persist();
      bump({ syncing: false, problem: null, signedOut: false, lastSync: now() });
      return true;
    } catch (e) {
      if (e instanceof DriveSignedOut) signedOut();
      else bump({ syncing: false, problem: "Couldn't reach Mailflare Drive. Changes are kept on this PC." });
      return false;
    } finally {
      syncing = null;
    }
  })();
  return syncing;
}

/** Saves one document: merge with Drive's latest, upload, remove the older copies. */
function save(sp: Space, kind: Kind): Promise<void> {
  const key = `${sp}:${kind}`;
  const prev = saving.get(key) ?? Promise.resolve();
  const next = prev.catch(() => {}).then(async () => {
    if (open.owns(sp)) { await open.sync(sp); dirty.delete(key); persist(); return; }
    if (!spaces[sp]) await setupSpaces();
    const folder = spaces[sp];
    if (!folder) return;
    const remote = await readRemote(sp, kind);
    merge(doc(sp, kind), remote.doc);
    dirty.delete(key);
    const newId = await upload(FILES[kind], JSON.stringify(doc(sp, kind)), folder);
    for (const id of remote.ids) if (id !== newId) await remove(id);
    persist();
  });
  saving.set(key, next);
  return next;
}

/** A change here: applied and shown at once, kept on this PC, then saved to Drive. */
function change(sp: Space, kind: Kind, fn: (d: Doc) => void) {
  fn(doc(sp, kind));
  dirty.add(`${sp}:${kind}`);
  persist();
  bump();
  save(sp, kind)
    .then(() => bump({ problem: null, lastSync: now() }))
    .catch((e) => {
      if (e instanceof DriveSignedOut) signedOut();
      else bump({ problem: "Not saved to Mailflare Drive yet. It will be when there's a connection." });
    });
}

const find = (sp: Space, kind: Kind, coll: string, id: string) => arr(doc(sp, kind), coll).find((o) => o.id === id);
const num = (v: unknown, d = 0) => (typeof v === "number" ? v : d);
const strList = (v: unknown) => (Array.isArray(v) ? v.map(String) : []);

// ── Reading ──

export function notes(): TnNote[] {
  return spaceList()
    .flatMap((sp) => arr(doc(sp, "notes"), "notes").filter((o) => !o.deleted).map((o) => ({
      sp, id: o.id, text: String(o.text ?? ""), created: num(o.created), updated: num(o.updated),
      labels: strList(o.labels), pinned: !!o.pinned, private: !!o.private,
      order: typeof o.order === "number" ? o.order : null,
    })))
    .sort((a, b) => Number(b.pinned) - Number(a.pinned) || rank(a) - rank(b));
}

/**
 * Where a note sits. Notes never moved by hand keep the newest-first order (-updated); a note dragged
 * into place keeps its `order`, a number between its new neighbours'. The web app ignores the field and
 * keeps sorting by date.
 */
export function rank(n: TnNote): number {
  return n.order ?? -n.updated;
}

/** Puts a note between two others (null: the start or end of the list). */
export function moveNote(n: TnNote, before: TnNote | null, after: TnNote | null) {
  const order = before && after ? (rank(before) + rank(after)) / 2 : before ? rank(before) + 1000 : after ? rank(after) - 1000 : 0;
  change(n.sp, "notes", () => {
    const o = find(n.sp, "notes", "notes", n.id);
    if (o) { o.order = order; o.updated = now(); }
  });
}

export function labels(): TnLabel[] {
  return spaceList().flatMap((sp) => arr(doc(sp, "notes"), "labels").filter((o) => !o.deleted)
    .map((o) => ({ sp, id: o.id, name: String(o.name ?? "") })))
    .sort((a, b) => a.name.localeCompare(b.name));
}

export function lists(): TnList[] {
  return spaceList()
    .flatMap((sp) => arr(doc(sp, "reminders"), "lists").filter((o) => !o.deleted)
      .map((o) => ({ sp, id: o.id, name: String(o.name ?? "Reminders"), pos: num(o.pos) })))
    .sort((a, b) => (a.sp === b.sp ? a.pos - b.pos : spaceList().indexOf(a.sp) - spaceList().indexOf(b.sp)));
}

export function items(): TnItem[] {
  return spaceList().flatMap((sp) => arr(doc(sp, "reminders"), "items").filter((o) => !o.deleted).map((o) => ({
    sp, id: o.id, listId: String(o.listId ?? ""), title: String(o.title ?? ""), notes: String(o.notes ?? ""),
    due: typeof o.due === "number" ? o.due : null, repeat: String(o.repeat || "never"), priority: num(o.priority),
    done: !!o.done, doneAt: typeof o.doneAt === "number" ? o.doneAt : null, pos: num(o.pos),
    created: num(o.created), updated: num(o.updated),
  })));
}

// ── Notes ──

export function addNote(sp: Space, text: string, labelId?: string): string {
  const id = uid();
  change(sp, "notes", (d) => {
    const o: Obj = { id, text, created: now(), updated: now() };
    if (labelId) o.labels = [labelId];
    arr(d, "notes").push(o);
  });
  return id;
}

/** Edits a note's text. The web app's formatted copy ("html") is dropped, so the web shows this text. */
export function editNote(n: TnNote, text: string) {
  change(n.sp, "notes", () => {
    const o = find(n.sp, "notes", "notes", n.id);
    if (o) { delete o.html; o.text = text; o.updated = now(); }
  });
}

export function setPinned(n: TnNote, pinned: boolean) {
  change(n.sp, "notes", () => { const o = find(n.sp, "notes", "notes", n.id); if (o) { o.pinned = pinned; o.updated = now(); } });
}

export function setNoteLabel(n: TnNote, labelId: string, on: boolean) {
  change(n.sp, "notes", () => {
    const o = find(n.sp, "notes", "notes", n.id);
    if (!o) return;
    const ids = strList(o.labels).filter((x) => x !== labelId);
    if (on) ids.push(labelId);
    o.labels = ids; o.updated = now();
  });
}

export function deleteNote(n: TnNote) {
  change(n.sp, "notes", () => { const o = find(n.sp, "notes", "notes", n.id); if (o) { o.deleted = true; o.updated = now(); } });
}

export function addLabel(sp: Space, name: string): string {
  const clean = name.trim().slice(0, 60);
  const existing = arr(doc(sp, "notes"), "labels").find((o) => !o.deleted && String(o.name).toLowerCase() === clean.toLowerCase());
  if (existing) return existing.id;
  const id = uid();
  change(sp, "notes", (d) => { arr(d, "labels").push({ id, name: clean, created: now(), updated: now() }); });
  return id;
}

export function renameLabel(l: TnLabel, name: string) {
  change(l.sp, "notes", () => { const o = find(l.sp, "notes", "labels", l.id); if (o) { o.name = name.trim().slice(0, 60); o.updated = now(); } });
}

/** Deletes a label and takes it off every note (the notes stay). */
export function deleteLabel(l: TnLabel) {
  change(l.sp, "notes", (d) => {
    const o = find(l.sp, "notes", "labels", l.id);
    if (o) { o.deleted = true; o.updated = now(); }
    for (const n of arr(d, "notes")) {
      const ids = strList(n.labels);
      if (ids.includes(l.id)) { n.labels = ids.filter((x) => x !== l.id); n.updated = now(); }
    }
  });
}

// ── Reminders ──

export function addList(sp: Space, name: string): string {
  const id = uid();
  change(sp, "reminders", (d) => {
    const pos = Math.max(-1, ...arr(d, "lists").map((o) => num(o.pos))) + 1;
    arr(d, "lists").push({ id, name: name.slice(0, 80), pos, created: now(), updated: now() });
  });
  return id;
}

export function renameList(l: TnList, name: string) {
  change(l.sp, "reminders", () => { const o = find(l.sp, "reminders", "lists", l.id); if (o) { o.name = name.slice(0, 80); o.updated = now(); } });
}

export function deleteList(l: TnList) {
  change(l.sp, "reminders", (d) => {
    const o = find(l.sp, "reminders", "lists", l.id);
    if (o) { o.deleted = true; o.updated = now(); }
    for (const i of arr(d, "items")) if (i.listId === l.id && !i.deleted) { i.deleted = true; i.updated = now(); }
  });
}

export function addItem(l: TnList, title: string, due: number | null = null): string {
  const id = uid();
  change(l.sp, "reminders", (d) => {
    const pos = Math.max(0, ...arr(d, "items").map((o) => num(o.pos))) + 1;
    arr(d, "items").push({ id, listId: l.id, title: title.slice(0, 500), notes: "", due, repeat: "never", priority: 0, done: false, pos, created: now(), updated: now() });
  });
  return id;
}

export function editItem(it: TnItem, patch: Partial<Pick<TnItem, "title" | "notes" | "due" | "repeat" | "priority" | "listId">>) {
  change(it.sp, "reminders", () => {
    const o = find(it.sp, "reminders", "items", it.id);
    if (!o) return;
    if (patch.title !== undefined) o.title = patch.title.slice(0, 500);
    if (patch.notes !== undefined) o.notes = patch.notes;
    if (patch.due !== undefined) { o.due = patch.due; if (patch.due === null) o.repeat = "never"; }
    if (patch.repeat !== undefined) o.repeat = patch.repeat;
    if (patch.priority !== undefined) o.priority = Math.max(0, Math.min(3, patch.priority));
    if (patch.listId !== undefined) o.listId = patch.listId;
    o.updated = now();
  });
}

/** The next time for a repeating reminder, exactly as the web app's JavaScript dates do it. */
export function nextDue(ts: number, rep: string): number {
  const d = new Date(ts);
  if (rep === "daily") d.setDate(d.getDate() + 1);
  else if (rep === "weekly") d.setDate(d.getDate() + 7);
  else if (rep === "biweekly") d.setDate(d.getDate() + 14);
  else if (rep === "monthly") d.setMonth(d.getMonth() + 1);
  else if (rep === "yearly") d.setFullYear(d.getFullYear() + 1);
  return d.getTime();
}

/** Ticks a reminder off (or back on). Completing a repeating one schedules the next, as the web app does. */
export function setDone(it: TnItem, done: boolean) {
  change(it.sp, "reminders", (d) => {
    const o = find(it.sp, "reminders", "items", it.id);
    if (!o || !!o.done === done) return;
    o.done = done; o.doneAt = done ? now() : null; o.updated = now();
    const rep = String(o.repeat || "never");
    if (done && typeof o.due === "number" && rep !== "never") {
      const copy: Obj = { ...structuredClone(o), id: uid(), done: false, doneAt: null, due: nextDue(o.due, rep), created: now(), updated: now() };
      for (const k of ["davName", "davEtag", "davSynced", "davUid"]) delete copy[k];
      arr(d, "items").push(copy);
      o.repeat = "never";
    }
  });
}

export function deleteItem(it: TnItem) {
  change(it.sp, "reminders", () => { const o = find(it.sp, "reminders", "items", it.id); if (o) { o.deleted = true; o.updated = now(); } });
}

export function clearCompleted(l: TnList) {
  change(l.sp, "reminders", (d) => {
    for (const i of arr(d, "items")) if (i.listId === l.id && i.done && !i.deleted) { i.deleted = true; i.updated = now(); }
  });
}
