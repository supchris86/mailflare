// Tasks & Notes' open protocols, shared by Post for Windows and the web app (worker/tasks-notes.html gets a build of this
// file, made by tools/build-tn-open.mjs): iCalendar for reminders (VTODO) and notes (VJOURNAL), Markdown for notes,
// other CalDAV accounts as spaces of their own, and zip files for exporting. The mapping is the same as Mailflare's
// CalDAV for Tasks & Notes (vps/patches/web/post-tasks-dav.ts) and Post Calendar's (TnIcs.kt), so a reminder looks the
// same whichever way it travels. A browser can't speak CalDAV to another server, so requests go through Mailflare's
// relay (POST /api/post-tasks/caldav), for the signed-in user; passwords stay on the device, sealed with a key that
// can't leave it (WebCrypto, kept in IndexedDB).

/* eslint-disable @typescript-eslint/no-explicit-any */
export type Kind = "notes" | "reminders";
export type Obj = Record<string, any> & { id: string; updated?: number; deleted?: boolean };
export type Doc = Record<string, any>;

export interface RelayRequest { url: string; method: string; depth?: string; body?: string; contentType?: string; username?: string; password?: string; ifMatch?: string; ifNoneMatch?: string }
export interface RelayAnswer { status: number; etag: string | null; location: string | null; body: string }

export interface TnOpenHost {
  /** Mailflare's CalDAV relay (POST /api/post-tasks/caldav with the session). */
  relay(req: RelayRequest): Promise<RelayAnswer>;
  /** The live document of a space (the app's own copy). */
  doc(sp: string, kind: Kind): Doc;
  /** Called after this module changed a document: keep it and redraw. */
  written(sp: string, kind: Kind): void;
  get(key: string): string | null;
  set(key: string, value: string): void;
}

let host: TnOpenHost | null = null;
export function init(h: TnOpenHost) { host = h; load(); }
const H = () => { if (!host) throw new Error("Tasks & Notes isn't ready"); return host; };

const now = () => Date.now();
export const uid = () => Array.from(crypto.getRandomValues(new Uint8Array(12)), (b) => b.toString(16).padStart(2, "0")).join("");
const list = (d: Doc, k: string): Obj[] => (Array.isArray(d[k]) ? d[k] : (d[k] = []));

// ─────────────────────────────────────────────────────────────────────────────────────────────────
// iCalendar
// ─────────────────────────────────────────────────────────────────────────────────────────────────

export const escapeText = (s: string) => s.replace(/\\/g, "\\\\").replace(/;/g, "\\;").replace(/,/g, "\\,").replace(/\r?\n/g, "\\n");
export const unescapeText = (s: string) => s.replace(/\\([nN,;\\])/g, (_, c: string) => (c === "n" || c === "N" ? "\n" : c));

function fold(line: string): string {
  const enc = new TextEncoder();
  if (enc.encode(line).length <= 75) return line;
  const out: string[] = [];
  let cur = "", size = 0;
  for (const ch of line) {
    const n = enc.encode(ch).length;
    if (size + n > (out.length ? 74 : 75)) { out.push(cur); cur = ""; size = 0; }
    cur += ch; size += n;
  }
  out.push(cur);
  return out.join("\r\n ");
}

export interface Prop { name: string; params: Record<string, string>; value: string; raw: string }
export interface Comp { name: string; props: Prop[]; children: Comp[] }

function parseLine(line: string): Prop | null {
  let quoted = false, colon = -1;
  for (let i = 0; i < line.length; i++) { const c = line[i]; if (c === '"') quoted = !quoted; else if (c === ":" && !quoted) { colon = i; break; } }
  if (colon < 1) return null;
  const head = line.slice(0, colon);
  const parts: string[] = [];
  let cur = ""; quoted = false;
  for (const c of head) { if (c === '"') quoted = !quoted; if (c === ";" && !quoted) { parts.push(cur); cur = ""; } else cur += c; }
  parts.push(cur);
  const params: Record<string, string> = {};
  for (const p of parts.slice(1)) { const eq = p.indexOf("="); if (eq > 0) params[p.slice(0, eq).trim().toUpperCase()] = p.slice(eq + 1).replace(/^"|"$/g, ""); }
  return { name: parts[0].trim().toUpperCase().replace(/^.*\./, ""), params, value: line.slice(colon + 1), raw: line };
}

/** The top-level components of a calendar text. */
export function parseIcs(text: string): Comp[] {
  const lines: string[] = [];
  for (const raw of text.replace(/^\uFEFF/, "").split(/\r\n|\n|\r/)) {
    if ((raw.startsWith(" ") || raw.startsWith("\t")) && lines.length) lines[lines.length - 1] += raw.slice(1);
    else if (raw) lines.push(raw);
  }
  const roots: Comp[] = [], stack: Comp[] = [];
  for (const l of lines) {
    const p = parseLine(l);
    if (!p) continue;
    if (p.name === "BEGIN") { const c: Comp = { name: p.value.trim().toUpperCase(), props: [], children: [] }; (stack.length ? stack[stack.length - 1].children : roots).push(c); stack.push(c); }
    else if (p.name === "END") stack.pop();
    else if (stack.length) stack[stack.length - 1].props.push(p);
  }
  return roots;
}

const first = (c: Comp, n: string) => c.props.find((p) => p.name === n);
const textOf = (c: Comp, n: string) => { const p = first(c, n); return p ? unescapeText(p.value) : undefined; };
const render = (c: Comp): string => [`BEGIN:${c.name}`, ...c.props.map((p) => p.raw), ...c.children.map(render), `END:${c.name}`].join("\r\n");

/** The VTODOs and VJOURNALs of a calendar file. */
export const components = (text: string) => parseIcs(text).filter((c) => c.name === "VCALENDAR").flatMap((c) => c.children).filter((c) => c.name === "VTODO" || c.name === "VJOURNAL");

const utc = (ms: number) => new Date(ms).toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, "");
const pad = (n: number) => String(n).padStart(2, "0");
const localDate = (ms: number) => { const d = new Date(ms); return `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}`; };

/** A DATE or DATE-TIME as epoch ms; a date alone is 9:00 that day here (reminders have a time). */
export function instant(p: Prop): { ms: number; allDay: boolean } | null {
  const m = /^(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2})(\d{2})(Z?))?$/.exec(p.value.trim());
  if (!m) return null;
  const [, y, mo, d, hh, mi, s, z] = m;
  if (hh === undefined || (p.params.VALUE ?? "").toUpperCase() === "DATE") return { ms: new Date(+y, +mo - 1, +d, 9, 0, 0).getTime(), allDay: true };
  if (z) return { ms: Date.UTC(+y, +mo - 1, +d, +hh, +mi, +s), allDay: false };
  const tz = p.params.TZID;
  if (tz) {
    // The wall-clock time in that zone: find the offset Intl gives for it.
    try {
      const guess = Date.UTC(+y, +mo - 1, +d, +hh, +mi, +s);
      const f = new Intl.DateTimeFormat("en-US", { timeZone: tz, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit" });
      const parts = Object.fromEntries(f.formatToParts(new Date(guess)).map((x) => [x.type, x.value]));
      const asZone = Date.UTC(+parts.year, +parts.month - 1, +parts.day, +parts.hour, +parts.minute, +parts.second);
      return { ms: guess - (asZone - guess), allDay: false };
    } catch { /* an unknown zone is read as local time */ }
  }
  return { ms: new Date(+y, +mo - 1, +d, +hh, +mi, +s).getTime(), allDay: false };
}

const REPEAT_TO_RRULE: Record<string, string> = { daily: "FREQ=DAILY", weekly: "FREQ=WEEKLY", biweekly: "FREQ=WEEKLY;INTERVAL=2", monthly: "FREQ=MONTHLY", yearly: "FREQ=YEARLY" };
export function repeatOf(rule?: string | null): { repeat: string; exact: boolean } {
  if (!rule) return { repeat: "never", exact: true };
  const parts = Object.fromEntries(rule.toUpperCase().split(";").map((p) => p.split("=") as [string, string]));
  const interval = Number(parts.INTERVAL ?? 1);
  const simple = Object.keys(parts).every((k) => ["FREQ", "INTERVAL", "WKST"].includes(k));
  const map: Record<string, string> = { DAILY: "daily", WEEKLY: interval === 2 ? "biweekly" : "weekly", MONTHLY: "monthly", YEARLY: "yearly" };
  const repeat = map[parts.FREQ] ?? "never";
  return { repeat, exact: simple && repeat !== "never" && (interval === 1 || (parts.FREQ === "WEEKLY" && interval === 2)) };
}
const toIcsPriority = (p: number) => (p >= 3 ? 1 : p === 2 ? 5 : p === 1 ? 9 : 0);
const fromIcsPriority = (p: number) => (!p ? 0 : p <= 4 ? 3 : p === 5 ? 2 : 1);

const TODO_FIELDS = new Set(["UID", "DTSTAMP", "CREATED", "LAST-MODIFIED", "SUMMARY", "DESCRIPTION", "DUE", "PRIORITY", "STATUS", "COMPLETED", "PERCENT-COMPLETE", "RRULE", "SEQUENCE"]);
const NOTE_FIELDS = new Set(["UID", "DTSTAMP", "CREATED", "LAST-MODIFIED", "SUMMARY", "DESCRIPTION", "DTSTART", "CATEGORIES", "CLASS", "SEQUENCE", "STATUS"]);
const extras = (c: Comp, known: Set<string>, keepRrule: boolean) => ({
  lines: c.props.filter((p) => !known.has(p.name) || (p.name === "RRULE" && keepRrule)).map((p) => p.raw),
  children: c.children.map(render),
});

export function calendar(inner: string[]): string {
  return ["BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//Post//Tasks & Notes//EN", ...inner, "END:VCALENDAR", ""].map((l) => (l.includes("\r\n") ? l : fold(l))).join("\r\n");
}

export function todoLines(item: Obj): string[] {
  const extra = (item.davExtra ?? { lines: [], children: [] }) as { lines: string[]; children: string[] };
  const repeat = item.repeat || "never";
  const kept = extra.lines.find((l) => /^RRULE[:;]/i.test(l));
  const keptRrule = kept && repeatOf(kept.slice(kept.indexOf(":") + 1)).repeat === repeat ? kept : undefined;
  const updated = Number(item.updated) || now();
  return [
    "BEGIN:VTODO",
    `UID:${escapeText(String(item.davUid || item.id))}`,
    `DTSTAMP:${utc(updated)}`,
    ...(item.created ? [`CREATED:${utc(Number(item.created))}`] : []),
    `LAST-MODIFIED:${utc(updated)}`,
    `SUMMARY:${escapeText(String(item.title ?? ""))}`,
    ...(item.notes ? [`DESCRIPTION:${escapeText(String(item.notes))}`] : []),
    ...(item.due != null && item.due !== "" ? [item.dueAllDay ? `DUE;VALUE=DATE:${localDate(Number(item.due))}` : `DUE:${utc(Number(item.due))}`] : []),
    ...(Number(item.priority) ? [`PRIORITY:${toIcsPriority(Number(item.priority))}`] : []),
    `STATUS:${item.done ? "COMPLETED" : "NEEDS-ACTION"}`,
    ...(item.done ? [`COMPLETED:${utc(Number(item.doneAt) || updated)}`, "PERCENT-COMPLETE:100"] : []),
    ...(repeat !== "never" && REPEAT_TO_RRULE[repeat] && !keptRrule ? [`RRULE:${REPEAT_TO_RRULE[repeat]}`] : []),
    ...extra.lines.filter((l) => !/^RRULE[:;]/i.test(l) || l === keptRrule),
    ...extra.children,
    "END:VTODO",
  ];
}

export function noteLines(note: Obj, labels: Obj[]): string[] {
  const all = String(note.text ?? "").split(/\r?\n/);
  const i = all.findIndex((l) => l.trim());
  const summary = i >= 0 ? all[i].trim() : "";
  const rest = i >= 0 ? all.slice(i + 1).join("\n").replace(/^\n+/, "") : "";
  const names = (Array.isArray(note.labels) ? note.labels : []).map((id: string) => labels.find((l) => l.id === id && !l.deleted)?.name).filter(Boolean) as string[];
  const extra = (note.davExtra ?? { lines: [], children: [] }) as { lines: string[]; children: string[] };
  const updated = Number(note.updated) || now();
  return [
    "BEGIN:VJOURNAL",
    `UID:${escapeText(String(note.davUid || note.id))}`,
    `DTSTAMP:${utc(updated)}`,
    ...(note.created ? [`CREATED:${utc(Number(note.created))}`, `DTSTART:${utc(Number(note.created))}`] : []),
    `LAST-MODIFIED:${utc(updated)}`,
    `SUMMARY:${escapeText(summary)}`,
    ...(rest ? [`DESCRIPTION:${escapeText(rest)}`] : []),
    ...(names.length ? [`CATEGORIES:${names.map(escapeText).join(",")}`] : []),
    ...(note.private ? ["CLASS:PRIVATE"] : []),
    "STATUS:FINAL",
    ...extra.lines,
    ...extra.children,
    "END:VJOURNAL",
  ];
}

export function applyTodo(o: Obj, c: Comp) {
  o.title = textOf(c, "SUMMARY") ?? "";
  o.notes = textOf(c, "DESCRIPTION") ?? "";
  const dueProp = first(c, "DUE") ?? first(c, "DTSTART");
  const due = dueProp ? instant(dueProp) : null;
  if (due) { o.due = due.ms; if (due.allDay) o.dueAllDay = true; else delete o.dueAllDay; } else { o.due = null; delete o.dueAllDay; }
  o.priority = fromIcsPriority(Number(textOf(c, "PRIORITY") ?? 0) || 0);
  const status = (textOf(c, "STATUS") ?? "").toUpperCase();
  const completed = first(c, "COMPLETED");
  const done = status === "COMPLETED" || !!completed || Number(textOf(c, "PERCENT-COMPLETE") ?? 0) >= 100;
  if (done && !o.done) o.doneAt = (completed && instant(completed)?.ms) || now();
  if (!done) o.doneAt = null;
  o.done = done;
  const rule = first(c, "RRULE")?.value;
  const rr = repeatOf(rule);
  o.repeat = rr.repeat;
  o.davExtra = extras(c, TODO_FIELDS, !!rule && !rr.exact);
  const u = textOf(c, "UID");
  if (u && u !== o.id) o.davUid = u; else delete o.davUid;
}

function categories(c: Comp): string[] {
  const out: string[] = [];
  for (const p of c.props.filter((x) => x.name === "CATEGORIES")) {
    let cur = "";
    for (let i = 0; i < p.value.length; i++) {
      const ch = p.value[i];
      if (ch === "\\" && i + 1 < p.value.length) { cur += p.value.slice(i, i + 2); i++; }
      else if (ch === ",") { out.push(unescapeText(cur).trim()); cur = ""; }
      else cur += ch;
    }
    out.push(unescapeText(cur).trim());
  }
  return out.filter(Boolean);
}

/** Fills a note from a VJOURNAL; `labelFor` finds or makes the label of a category name. */
export function applyNote(o: Obj, c: Comp, labelFor: (name: string) => string) {
  const summary = (textOf(c, "SUMMARY") ?? "").trim();
  const desc = textOf(c, "DESCRIPTION") ?? "";
  o.text = summary ? (desc ? `${summary}\n${desc}` : summary) : desc;
  delete o.html;
  const cls = (textOf(c, "CLASS") ?? "").toUpperCase();
  o.private = cls === "PRIVATE" || cls === "CONFIDENTIAL";
  o.labels = categories(c).map(labelFor);
  o.davExtra = extras(c, NOTE_FIELDS, false);
  const created = first(c, "CREATED");
  if (created && !o.created) o.created = instant(created)?.ms ?? now();
  const u = textOf(c, "UID");
  if (u && u !== o.id) o.davUid = u; else delete o.davUid;
}

// ─────────────────────────────────────────────────────────────────────────────────────────────────
// Markdown
// ─────────────────────────────────────────────────────────────────────────────────────────────────

export function noteMarkdown(note: Obj, labels: Obj[]): string {
  const names = (Array.isArray(note.labels) ? note.labels : []).map((id: string) => labels.find((l) => l.id === id && !l.deleted)?.name).filter(Boolean) as string[];
  const head: string[] = [];
  if (names.length) head.push(`labels: [${names.map((n) => JSON.stringify(n)).join(", ")}]`);
  if (note.pinned) head.push("pinned: true");
  if (note.private) head.push("private: true");
  if (note.created) head.push(`created: ${new Date(Number(note.created)).toISOString()}`);
  if (note.updated) head.push(`updated: ${new Date(Number(note.updated)).toISOString()}`);
  return (head.length ? `---\n${head.join("\n")}\n---\n\n` : "") + String(note.text ?? "").trimEnd() + "\n";
}

export interface MdNote { text: string; labels: string[]; pinned: boolean; private: boolean; created: number | null }

export function parseMarkdown(md: string, fallbackTitle?: string): MdNote {
  let body = md.replace(/\r\n/g, "\n").replace(/^\uFEFF/, "");
  const labels: string[] = []; let pinned = false, priv = false, created: number | null = null;
  if (body.startsWith("---\n")) {
    const end = body.indexOf("\n---", 4);
    if (end > 0) {
      for (const line of body.slice(4, end).split("\n")) {
        const k = line.split(":")[0].trim().toLowerCase(), v = line.slice(line.indexOf(":") + 1).trim();
        if (k === "labels" || k === "tags") labels.push(...v.replace(/^\[|\]$/g, "").split(",").map((s) => s.trim().replace(/^["']|["']$/g, "").replace(/^#/, "")).filter(Boolean));
        else if (k === "pinned") pinned = v === "true";
        else if (k === "private") priv = v === "true";
        else if (k === "created" || k === "date") { const t = Date.parse(v); if (!Number.isNaN(t)) created = t; }
      }
      body = body.slice(end + 4).replace(/^\n+/, "");
    }
  }
  let text = body.trimEnd();
  const line1 = text.split("\n")[0] ?? "";
  if (line1.startsWith("# ")) text = line1.slice(2).trim() + text.slice(line1.length);
  else if (fallbackTitle && text && !line1.includes(fallbackTitle)) text = `${fallbackTitle}\n${text}`;
  if (!text && fallbackTitle) text = fallbackTitle;
  return { text, labels: [...new Set(labels)], pinned, private: priv, created };
}

// ─────────────────────────────────────────────────────────────────────────────────────────────────
// Zip (store to write; store or deflate to read)
// ─────────────────────────────────────────────────────────────────────────────────────────────────

const CRC = (() => { const t = new Uint32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
const crc32 = (b: Uint8Array) => { let c = 0xffffffff; for (let i = 0; i < b.length; i++) c = CRC[(c ^ b[i]) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };

export function zip(files: { name: string; data: Uint8Array }[]): Uint8Array {
  const enc = new TextEncoder();
  const parts: Uint8Array[] = [], central: Uint8Array[] = [];
  let offset = 0;
  const d = new Date();
  const time = (d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() >> 1);
  const date = ((d.getFullYear() - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate();
  for (const f of files) {
    const name = enc.encode(f.name), crc = crc32(f.data);
    const lh = new DataView(new ArrayBuffer(30));
    lh.setUint32(0, 0x04034b50, true); lh.setUint16(4, 20, true); lh.setUint16(6, 0x0800, true); lh.setUint16(8, 0, true);
    lh.setUint16(10, time, true); lh.setUint16(12, date, true); lh.setUint32(14, crc, true); lh.setUint32(18, f.data.length, true); lh.setUint32(22, f.data.length, true);
    lh.setUint16(26, name.length, true); lh.setUint16(28, 0, true);
    parts.push(new Uint8Array(lh.buffer), name, f.data);
    const ch = new DataView(new ArrayBuffer(46));
    ch.setUint32(0, 0x02014b50, true); ch.setUint16(4, 20, true); ch.setUint16(6, 20, true); ch.setUint16(8, 0x0800, true); ch.setUint16(10, 0, true);
    ch.setUint16(12, time, true); ch.setUint16(14, date, true); ch.setUint32(16, crc, true); ch.setUint32(20, f.data.length, true); ch.setUint32(24, f.data.length, true);
    ch.setUint16(28, name.length, true); ch.setUint32(42, offset, true);
    central.push(new Uint8Array(ch.buffer), name);
    offset += 30 + name.length + f.data.length;
  }
  const size = central.reduce((n, p) => n + p.length, 0);
  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true); end.setUint16(8, files.length, true); end.setUint16(10, files.length, true); end.setUint32(12, size, true); end.setUint32(16, offset, true);
  const all = [...parts, ...central, new Uint8Array(end.buffer)];
  const out = new Uint8Array(all.reduce((n, p) => n + p.length, 0));
  let at = 0; for (const p of all) { out.set(p, at); at += p.length; }
  return out;
}

async function inflateRaw(data: Uint8Array): Promise<Uint8Array> {
  const ds = new (globalThis as any).DecompressionStream("deflate-raw");
  const stream = new Blob([data as BlobPart]).stream().pipeThrough(ds);
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

export async function unzip(data: Uint8Array): Promise<{ name: string; data: Uint8Array }[]> {
  const v = new DataView(data.buffer, data.byteOffset, data.byteLength);
  let end = -1;
  for (let i = data.length - 22; i >= Math.max(0, data.length - 65557); i--) if (v.getUint32(i, true) === 0x06054b50) { end = i; break; }
  if (end < 0) throw new Error("Not a zip file");
  const count = v.getUint16(end + 10, true);
  let p = v.getUint32(end + 16, true);
  const out: { name: string; data: Uint8Array }[] = [];
  const dec = new TextDecoder();
  for (let i = 0; i < count; i++) {
    if (v.getUint32(p, true) !== 0x02014b50) break;
    const method = v.getUint16(p + 10, true), csize = v.getUint32(p + 20, true);
    const nlen = v.getUint16(p + 28, true), xlen = v.getUint16(p + 30, true), clen = v.getUint16(p + 32, true), local = v.getUint32(p + 42, true);
    const name = dec.decode(data.subarray(p + 46, p + 46 + nlen));
    p += 46 + nlen + xlen + clen;
    if (name.endsWith("/")) continue;
    const start = local + 30 + v.getUint16(local + 26, true) + v.getUint16(local + 28, true);
    const raw = data.subarray(start, start + csize);
    if (method === 0) out.push({ name, data: raw });
    else if (method === 8) out.push({ name, data: await inflateRaw(raw) });
  }
  return out;
}

// ─────────────────────────────────────────────────────────────────────────────────────────────────
// Import and export
// ─────────────────────────────────────────────────────────────────────────────────────────────────

export interface Imported { reminders: { item: Obj; list: string | null }[]; notes: { note: Obj; labels: string[] }[] }

export async function readFiles(files: { name: string; data: Uint8Array }[]): Promise<Imported> {
  const out: Imported = { reminders: [], notes: [] };
  const dec = new TextDecoder();
  const one = async (name: string, data: Uint8Array) => {
    const lower = name.toLowerCase();
    if (lower.endsWith(".zip")) { for (const f of await unzip(data)) await one(f.name.split("/").pop() ?? f.name, f.data); return; }
    const text = dec.decode(data);
    if (lower.endsWith(".ics") || text.trimStart().startsWith("BEGIN:VCALENDAR")) {
      for (const c of components(text)) {
        const o = { id: "" } as Obj;
        if (c.name === "VTODO") {
          applyTodo(o, c);
          const listName = textOf(c, "X-POST-LIST") ?? null;
          o.davExtra.lines = o.davExtra.lines.filter((l: string) => !/^X-POST-LIST/i.test(l));
          out.reminders.push({ item: o, list: listName });
        } else {
          const names: string[] = [];
          applyNote(o, c, (n) => { names.push(n); return n; });
          delete o.labels;
          out.notes.push({ note: o, labels: names });
        }
      }
    } else if (/\.(md|markdown|txt)$/.test(lower)) {
      const md = parseMarkdown(text, /\.(md|markdown)$/.test(lower) ? name.replace(/\.[^.]+$/, "").trim() : undefined);
      if (md.text.trim()) out.notes.push({ note: { id: "", text: md.text, pinned: md.pinned, private: md.private, ...(md.created ? { created: md.created } : {}) }, labels: md.labels });
    }
  };
  for (const f of files) await one(f.name, f.data);
  return out;
}

const cleanForImport = (o: Obj) => { for (const k of ["davName", "davEtag", "davSynced", "davColl"]) delete o[k]; return o; };

/** Adds what was read to the documents: reminders to the list named in the file (made when missing) or to `listId`. */
export function importInto(imp: Imported, spaceOfList: (listId: string) => string | null, defaultList: { sp: string; id: string } | null, notesSpace: string): { reminders: number; notes: number } {
  const h = H();
  const touched = new Set<string>();
  for (const { item, list: name } of imp.reminders) {
    let target = defaultList;
    if (name) {
      const sp = defaultList?.sp ?? "my";
      const d = h.doc(sp, "reminders");
      let l = list(d, "lists").find((x) => !x.deleted && String(x.name).toLowerCase() === name.toLowerCase());
      if (!l) { l = { id: uid(), name: name.slice(0, 80), pos: list(d, "lists").reduce((m, x) => Math.max(m, Number(x.pos) || 0), 0) + 1, created: now(), updated: now() }; list(d, "lists").push(l); }
      target = { sp, id: l.id };
    }
    if (!target) {
      const d = h.doc("my", "reminders");
      const l = { id: uid(), name: "Imported", pos: list(d, "lists").length, created: now(), updated: now() };
      list(d, "lists").push(l);
      target = { sp: "my", id: l.id };
    }
    const sp = spaceOfList(target.id) ?? target.sp;
    const d = h.doc(sp, "reminders");
    const pos = list(d, "items").reduce((m, x) => Math.max(m, Number(x.pos) || 0), 0) + 1;
    list(d, "items").push(cleanForImport({ ...item, id: uid(), listId: target.id, pos, created: item.created || now(), updated: now(), repeat: item.repeat || "never" }));
    touched.add(sp);
  }
  if (imp.notes.length) {
    const d = h.doc(notesSpace, "notes");
    const labelId = (name: string) => {
      const clean = name.trim().slice(0, 60);
      const l = list(d, "labels").find((x) => !x.deleted && String(x.name).toLowerCase() === clean.toLowerCase());
      if (l) return l.id;
      const n = { id: uid(), name: clean, created: now(), updated: now() };
      list(d, "labels").push(n);
      return n.id;
    };
    for (const { note, labels } of imp.notes) list(d, "notes").push(cleanForImport({ ...note, id: uid(), labels: labels.map(labelId), created: note.created || now(), updated: now() }));
  }
  for (const sp of touched) h.written(sp, "reminders");
  if (imp.notes.length) h.written(notesSpace, "notes");
  return { reminders: imp.reminders.length, notes: imp.notes.length };
}

/** All reminders as one calendar; each names its list (X-POST-LIST) so an import puts it back. */
export function exportReminders(spaces: string[], label: (sp: string) => string | null): { text: string; count: number } {
  const comps: string[] = [];
  let count = 0;
  for (const sp of spaces) {
    const d = H().doc(sp, "reminders");
    const lists = new Map(list(d, "lists").filter((l) => !l.deleted).map((l) => [l.id, l]));
    for (const it of list(d, "items").filter((i) => !i.deleted && lists.has(i.listId))) {
      const lines = todoLines(it);
      const l = lists.get(it.listId)!;
      lines.splice(lines.length - 1, 0, `X-POST-LIST:${escapeText(String(l.name) + (label(sp) ? ` (${label(sp)})` : ""))}`);
      comps.push(...lines); count++;
    }
  }
  return { text: calendar(comps), count };
}

export function exportNotesIcs(spaces: string[]): { text: string; count: number } {
  const comps: string[] = []; let count = 0;
  for (const sp of spaces) {
    const d = H().doc(sp, "notes");
    for (const n of list(d, "notes").filter((x) => !x.deleted)) { comps.push(...noteLines(n, list(d, "labels"))); count++; }
  }
  return { text: calendar(comps), count };
}

export function exportMarkdown(spaces: string[], label: (sp: string) => string | null): { data: Uint8Array; count: number } {
  const enc = new TextEncoder();
  const files: { name: string; data: Uint8Array }[] = [];
  const used = new Set<string>();
  for (const sp of spaces) {
    const d = H().doc(sp, "notes");
    for (const n of list(d, "notes").filter((x) => !x.deleted)) {
      const title = (String(n.text ?? "").split("\n").map((s) => s.trim()).find(Boolean) ?? "Note").replace(/[\\/:*?"<>|#]/g, " ").trim().slice(0, 60) || "Note";
      const base = (label(sp) ? `${label(sp)}/` : "") + title;
      let name = `${base}.md`, i = 2;
      while (used.has(name.toLowerCase())) name = `${base} ${i++}.md`;
      used.add(name.toLowerCase());
      files.push({ name, data: enc.encode(noteMarkdown(n, list(d, "labels"))) });
    }
  }
  return { data: zip(files), count: files.length };
}

// ─────────────────────────────────────────────────────────────────────────────────────────────────
// Other CalDAV accounts
// ─────────────────────────────────────────────────────────────────────────────────────────────────

export interface Coll { href: string; comp: "VTODO" | "VJOURNAL"; name: string; color: string | null }
export interface Account { id: string; label: string; server: string; username: string; secret: string; home: string | null; colls: Coll[]; lastSync: number; problem: string | null }

const ACCOUNTS = "post.tasks-notes.caldav";
let accounts: Account[] = [];
function load() { try { accounts = JSON.parse(H().get(ACCOUNTS) ?? "[]"); } catch { accounts = []; } }
function save() { H().set(ACCOUNTS, JSON.stringify(accounts)); }
const PREFIX = "d-";
export const owns = (sp: string) => sp.startsWith(PREFIX);
export const all = () => accounts.slice();
export const spaces = () => accounts.map((a) => PREFIX + a.id);
export const account = (sp: string) => accounts.find((a) => PREFIX + a.id === sp) ?? null;
export const label = (sp: string) => account(sp)?.label ?? null;
const update = (id: string, patch: Partial<Account>) => { accounts = accounts.map((a) => (a.id === id ? { ...a, ...patch } : a)); save(); };

// The password, sealed with an AES key that can't be read out (kept in IndexedDB).
async function keyFor(): Promise<CryptoKey> {
  const db: IDBDatabase = await new Promise((ok, no) => { const r = indexedDB.open("post-tn-open", 1); r.onupgradeneeded = () => r.result.createObjectStore("keys"); r.onsuccess = () => ok(r.result); r.onerror = () => no(r.error); });
  const got: CryptoKey | undefined = await new Promise((ok) => { const r = db.transaction("keys").objectStore("keys").get("caldav"); r.onsuccess = () => ok(r.result); r.onerror = () => ok(undefined); });
  if (got) return got;
  const k = await crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
  await new Promise((ok) => { const t = db.transaction("keys", "readwrite"); t.objectStore("keys").put(k, "caldav"); t.oncomplete = ok; t.onerror = ok; });
  return k;
}
const b64 = (b: Uint8Array) => btoa(String.fromCharCode(...b));
const unb64 = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
async function seal(plain: string) { const iv = crypto.getRandomValues(new Uint8Array(12)); const c = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, await keyFor(), new TextEncoder().encode(plain)); return b64(iv) + ":" + b64(new Uint8Array(c)); }
async function open(sealed: string) { const [iv, d] = sealed.split(":"); const p = await crypto.subtle.decrypt({ name: "AES-GCM", iv: unb64(iv) }, await keyFor(), unb64(d)); return new TextDecoder().decode(p); }

class DavError extends Error { constructor(msg: string, readonly status: number) { super(msg); } }

const DAV = "DAV:", CALDAV = "urn:ietf:params:xml:ns:caldav", APPLE = "http://apple.com/ns/ical/";
const xesc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

class Client {
  constructor(private user: string, private pass: string) {}
  async send(method: string, url: string, opts: { depth?: string; body?: string; ifMatch?: string; ifNoneMatch?: string; contentType?: string } = {}): Promise<RelayAnswer & { url: string }> {
    let at = url;
    for (let hop = 0; hop < 5; hop++) {
      const r = await H().relay({ url: at, method, username: this.user, password: this.pass, ...opts });
      if (r.status === 401) throw new DavError("The server didn't accept the user name and password", 401);
      if ([301, 302, 303, 307, 308].includes(r.status) && r.location) {
        const next = new URL(r.location, at);
        if (next.host !== new URL(at).host) throw new DavError("The server redirected to another server", r.status);
        at = next.toString(); continue;
      }
      return { ...r, url: at };
    }
    throw new DavError("Too many redirects", 310);
  }
  async multistatus(method: string, url: string, depth: string, body: string) {
    const r = await this.send(method, url, { depth, body, contentType: "application/xml; charset=utf-8" });
    if (r.status !== 207) throw new DavError(`The server answered ${method} with ${r.status}`, r.status);
    const doc = new DOMParser().parseFromString(r.body, "application/xml");
    const responses = Array.from(doc.getElementsByTagNameNS(DAV, "response")).map((resp) => {
      const hrefEl = resp.getElementsByTagNameNS(DAV, "href")[0];
      const props: Element[] = [];
      let status = 200;
      for (const ps of Array.from(resp.getElementsByTagNameNS(DAV, "propstat"))) {
        const st = ps.getElementsByTagNameNS(DAV, "status")[0]?.textContent ?? "";
        if (/ 2\d\d /.test(st)) { const p = ps.getElementsByTagNameNS(DAV, "prop")[0]; if (p) props.push(...Array.from(p.children)); }
      }
      const own = Array.from(resp.children).find((c) => c.localName === "status" && c.namespaceURI === DAV)?.textContent;
      if (own) status = Number(/ (\d{3}) /.exec(own)?.[1] ?? 200);
      return { href: new URL(hrefEl?.textContent?.trim() ?? "", r.url).toString(), props, status };
    });
    return { responses, at: r.url };
  }
}
const prop = (props: Element[], ns: string, name: string) => props.find((p) => p.namespaceURI === ns && p.localName === name);
const ptext = (props: Element[], ns: string, name: string) => prop(props, ns, name)?.textContent?.trim() || null;
const propfindBody = (props: [string, string][]) => `<?xml version="1.0" encoding="utf-8"?><d:propfind xmlns:d="DAV:" xmlns:c="${CALDAV}" xmlns:a="${APPLE}" xmlns:cs="http://calendarserver.org/ns/"><d:prop>${props.map(([p, n]) => `<${p}:${n}/>`).join("")}</d:prop></d:propfind>`;

export function normalize(server: string): string | null {
  const s = server.trim();
  if (!s) return null;
  try { const u = new URL(s.includes("://") ? s : `https://${s}`); return u.protocol === "https:" ? u.toString() : null; } catch { return null; }
}

async function discover(c: Client, server: string, knownHome: string | null): Promise<{ home: string; colls: Coll[] }> {
  let home = knownHome;
  if (!home) {
    for (const start of [new URL("/.well-known/caldav", server).toString(), server]) {
      try {
        const { responses, at } = await c.multistatus("PROPFIND", start, "0", propfindBody([["d", "current-user-principal"], ["c", "calendar-home-set"]]));
        const r = responses[0];
        const homeHref = r && prop(r.props, CALDAV, "calendar-home-set")?.getElementsByTagNameNS(DAV, "href")[0]?.textContent?.trim();
        if (homeHref) { home = new URL(homeHref, at).toString(); break; }
        const pHref = r && prop(r.props, DAV, "current-user-principal")?.getElementsByTagNameNS(DAV, "href")[0]?.textContent?.trim();
        if (pHref) {
          const p = await c.multistatus("PROPFIND", new URL(pHref, at).toString(), "0", propfindBody([["c", "calendar-home-set"]]));
          const h2 = p.responses[0] && prop(p.responses[0].props, CALDAV, "calendar-home-set")?.getElementsByTagNameNS(DAV, "href")[0]?.textContent?.trim();
          if (h2) { home = new URL(h2, p.at).toString(); break; }
        }
      } catch (e) { if (e instanceof DavError && e.status === 401) throw e; }
    }
    home ??= server;
  }
  const { responses } = await c.multistatus("PROPFIND", home, "1", propfindBody([["d", "resourcetype"], ["d", "displayname"], ["c", "supported-calendar-component-set"], ["a", "calendar-color"]]));
  const colls: Coll[] = [];
  for (const r of responses) {
    const type = prop(r.props, DAV, "resourcetype");
    if (!type || !type.getElementsByTagNameNS(CALDAV, "calendar").length) continue;
    const comps = Array.from(prop(r.props, CALDAV, "supported-calendar-component-set")?.getElementsByTagNameNS(CALDAV, "comp") ?? []).map((e) => (e.getAttribute("name") ?? "").toUpperCase());
    const name = ptext(r.props, DAV, "displayname") ?? decodeURIComponent(new URL(r.href).pathname.split("/").filter(Boolean).pop() ?? "Tasks");
    const color = ptext(r.props, APPLE, "calendar-color")?.slice(0, 7) ?? null;
    if (!comps.length || comps.includes("VTODO")) colls.push({ href: r.href, comp: "VTODO", name, color });
    if (comps.includes("VJOURNAL")) colls.push({ href: r.href, comp: "VJOURNAL", name, color });
  }
  return { home, colls };
}

export async function add(labelText: string, server: string, username: string, password: string): Promise<string> {
  const url = normalize(server);
  if (!url) throw new Error("Enter the server's address (https://…)");
  const c = new Client(username, password);
  let found;
  try { found = await discover(c, url, null); } catch (e) { throw new Error(e instanceof DavError && e.status === 401 ? "The server didn't accept that user name and password" : (e as Error).message); }
  if (!found.colls.length) throw new Error("No task lists or journals were found at that address");
  const a: Account = { id: uid().slice(0, 10), label: labelText.trim() || new URL(url).host, server: url, username: username.trim(), secret: await seal(password), home: found.home, colls: found.colls, lastSync: 0, problem: null };
  accounts = [...accounts, a]; save();
  return PREFIX + a.id;
}

export function remove(sp: string) { accounts = accounts.filter((a) => PREFIX + a.id !== sp); save(); }
export function rename(sp: string, text: string) { const a = account(sp); if (a && text.trim()) update(a.id, { label: text.trim() }); }

const dirty = (o: Obj) => (Number(o.updated) || 0) > (Number(o.davSynced) || -1);
const memberName = (o: Obj) => (o.davName ? String(o.davName) : null);
const dropId = (arr: Obj[], id: string) => { const i = arr.findIndex((x) => x.id === id); if (i >= 0) arr.splice(i, 1); };
const running = new Map<string, Promise<void>>();

export async function syncAll() { for (const sp of spaces()) await sync(sp).catch(() => {}); }

/** One account, both ways (one sync at a time per account). */
export function sync(sp: string): Promise<void> {
  const prev = running.get(sp);
  if (prev) return prev;
  const job = (async () => {
    const a = account(sp);
    if (!a) return;
    try {
      const c = new Client(a.username, await open(a.secret));
      let { home, colls } = await discover(c, a.server, a.home);
      // Lists made, renamed or deleted here go first; a new one is then found on the server with the rest.
      if (await listsUp(c, sp, home)) ({ home, colls } = await discover(c, a.server, home));
      update(a.id, { home, colls });
      listsDown(sp, colls.filter((x) => x.comp === "VTODO"));
      for (const coll of colls.filter((x) => x.comp === "VTODO")) await syncReminders(c, sp, coll);
      await syncNotes(c, sp, colls.filter((x) => x.comp === "VJOURNAL"));
      update(a.id, { lastSync: now(), problem: null });
    } catch (e) {
      update(a.id, { problem: e instanceof DavError && e.status === 401 ? "The server no longer accepts the password" : (e as Error).message || "Couldn't reach the server" });
      throw e;
    } finally {
      H().written(sp, "reminders"); H().written(sp, "notes");
    }
  })().finally(() => running.delete(sp));
  running.set(sp, job);
  return job;
}

/** Lists changed here, to the server; true when one was made (so the collections are read again). */
async function listsUp(c: Client, sp: string, home: string): Promise<boolean> {
  const d = H().doc(sp, "reminders");
  let made = false;
  for (const l of list(d, "lists").slice()) {
    const href = l.davHref as string | undefined;
    const name = String(l.name || "Reminders");
    if (l.deleted && href) {
      await c.send("DELETE", href).catch(() => {});
      dropId(list(d, "lists"), l.id);
      for (const it of list(d, "items").filter((i) => i.listId === l.id)) dropId(list(d, "items"), it.id);
    } else if (!href && !l.deleted) {
      const url = new URL(crypto.randomUUID() + "/", home.endsWith("/") ? home : home + "/").toString();
      const r = await c.send("MKCALENDAR", url, { contentType: "application/xml; charset=utf-8", body: `<?xml version="1.0" encoding="utf-8"?><c:mkcalendar xmlns:d="DAV:" xmlns:c="${CALDAV}"><d:set><d:prop><d:displayname>${xesc(name)}</d:displayname><c:supported-calendar-component-set><c:comp name="VTODO"/></c:supported-calendar-component-set></d:prop></d:set></c:mkcalendar>` });
      if (r.status < 200 || r.status > 299) throw new DavError(`The server didn't make the list “${name}” (${r.status})`, r.status);
      l.davHref = url; l.davSynced = l.updated; made = true;
    } else if (href && dirty(l)) {
      await c.send("PROPPATCH", href, { contentType: "application/xml; charset=utf-8", body: `<?xml version="1.0" encoding="utf-8"?><d:propertyupdate xmlns:d="DAV:"><d:set><d:prop><d:displayname>${xesc(name)}</d:displayname></d:prop></d:set></d:propertyupdate>` }).catch(() => {});
      l.davSynced = l.updated;
    }
  }
  return made;
}

/** The server's task lists, here. */
function listsDown(sp: string, todo: Coll[]) {
  const d = H().doc(sp, "reminders");
  const same = (a?: string, b?: string) => !!a && !!b && new URL(a).pathname.replace(/\/?$/, "/") === new URL(b).pathname.replace(/\/?$/, "/");
  const byHref = (href: string) => list(d, "lists").find((l) => same(l.davHref, href));
  todo.forEach((coll, i) => {
    const l = byHref(coll.href);
    if (!l) list(d, "lists").push({ id: uid(), name: coll.name, pos: i, davHref: coll.href, color: coll.color ?? "", created: now(), updated: now(), davSynced: now() });
    else if (l.name !== coll.name && !dirty(l)) { const t = now(); l.name = coll.name; l.updated = t; l.davSynced = t; }
  });
  for (const l of list(d, "lists").filter((x) => x.davHref && !todo.some((t) => same(t.href, x.davHref)))) {
    dropId(list(d, "lists"), l.id);
    for (const it of list(d, "items").filter((i) => i.listId === l.id)) dropId(list(d, "items"), it.id);
  }
}

async function etags(c: Client, coll: string): Promise<Map<string, string>> {
  const { responses } = await c.multistatus("PROPFIND", coll, "1", propfindBody([["d", "getetag"], ["d", "resourcetype"]]));
  const base = new URL(coll).pathname.replace(/\/?$/, "/");
  const out = new Map<string, string>();
  for (const r of responses) {
    const path = new URL(r.href).pathname;
    if (!path.startsWith(base) || path === base) continue;
    const rest = path.slice(base.length).replace(/\/$/, "");
    if (!rest || rest.includes("/")) continue;
    if (prop(r.props, DAV, "resourcetype")?.children.length) continue;
    out.set(decodeURIComponent(rest), ptext(r.props, DAV, "getetag") ?? "");
  }
  return out;
}

async function multiget(c: Client, coll: string, names: string[]): Promise<Map<string, { text: string; etag: string }>> {
  const out = new Map<string, { text: string; etag: string }>();
  const base = new URL(coll);
  for (let i = 0; i < names.length; i += 50) {
    const chunk = names.slice(i, i + 50);
    const body = `<?xml version="1.0" encoding="utf-8"?><c:calendar-multiget xmlns:d="DAV:" xmlns:c="${CALDAV}"><d:prop><d:getetag/><c:calendar-data/></d:prop>${chunk.map((n) => `<d:href>${xesc(new URL(encodeURIComponent(n), base).pathname)}</d:href>`).join("")}</c:calendar-multiget>`;
    const { responses } = await c.multistatus("REPORT", coll, "1", body);
    for (const r of responses) {
      const name = decodeURIComponent(new URL(r.href).pathname.split("/").filter(Boolean).pop() ?? "");
      const text = ptext(r.props, CALDAV, "calendar-data");
      if (text) out.set(name, { text, etag: ptext(r.props, DAV, "getetag") ?? "" });
    }
  }
  return out;
}

async function push(c: Client, coll: string, arr: Obj[], mine: Obj[], ics: (o: Obj) => string): Promise<Set<string>> {
  const written = new Set<string>();
  for (const o of mine) {
    const name = memberName(o);
    const url = (n: string) => new URL(encodeURIComponent(n), coll.endsWith("/") ? coll : coll + "/").toString();
    if (o.deleted) {
      if (name) await c.send("DELETE", url(name), { ifMatch: o.davEtag || undefined }).catch(() => {});
      dropId(arr, o.id);
    } else if (!name) {
      const n = `${o.id}.ics`;
      const r = await c.send("PUT", url(n), { body: ics(o), contentType: "text/calendar; charset=utf-8", ifNoneMatch: "*" });
      if (r.status < 200 || r.status > 299) throw new DavError(`The server didn't take “${String(o.title ?? o.text ?? "").slice(0, 40)}” (${r.status})`, r.status);
      o.davName = n; o.davEtag = r.etag ?? ""; o.davSynced = o.updated; written.add(n);
    } else if (dirty(o)) {
      const r = await c.send("PUT", url(name), { body: ics(o), contentType: "text/calendar; charset=utf-8", ifMatch: o.davEtag || undefined });
      if (r.status >= 200 && r.status <= 299) { o.davEtag = r.etag ?? ""; o.davSynced = o.updated; written.add(name); }
      else if (r.status === 412) { o.davEtag = ""; o.davSynced = o.updated; } // changed there too: the server's copy comes down
      else if (r.status === 404 || r.status === 410) { delete o.davName; delete o.davEtag; }
      else throw new DavError(`The server didn't take a change (${r.status})`, r.status);
    }
  }
  return written;
}

async function pull(c: Client, coll: string, arr: Obj[], filter: (o: Obj) => boolean, pushed: Set<string>, apply: (o: Obj, comp: Comp) => boolean) {
  const remote = await etags(c, coll);
  const local = new Map(arr.filter(filter).filter((o) => memberName(o)).map((o) => [memberName(o)!, o]));
  const want = [...remote].filter(([n, e]) => /\.ics$/i.test(n) && (!local.get(n) || !local.get(n)!.davEtag || local.get(n)!.davEtag !== e || pushed.has(n))).map(([n]) => n);
  const bodies = want.length ? await multiget(c, coll, want) : new Map();
  for (const [n, { text, etag }] of bodies) {
    const comp = components(text)[0];
    if (!comp) continue;
    const existing = local.get(n);
    const o: Obj = existing ? { ...existing } : { id: uid(), created: now() };
    if (!apply(o, comp)) continue;
    const t = Math.max(now(), (Number(existing?.updated) || 0) + 1);
    Object.assign(o, { davName: n, davEtag: etag || remote.get(n) || "", updated: t, davSynced: t });
    delete o.deleted;
    if (existing) { for (const k of Object.keys(existing)) delete existing[k]; Object.assign(existing, o); } else arr.push(o);
  }
  for (const o of arr.filter((x) => filter(x) && memberName(x) && !remote.has(memberName(x)!))) dropId(arr, o.id);
}

async function syncReminders(c: Client, sp: string, coll: Coll) {
  const d = H().doc(sp, "reminders");
  const l = list(d, "lists").find((x) => x.davHref && new URL(x.davHref).pathname.replace(/\/?$/, "/") === new URL(coll.href).pathname.replace(/\/?$/, "/"));
  if (!l) return;
  l.davHref = coll.href;
  const items = list(d, "items");
  const mine = items.filter((i) => i.listId === l.id);
  const pushed = await push(c, coll.href, items, mine, (o) => calendar(todoLines(o)));
  await pull(c, coll.href, items, (o) => o.listId === l.id, pushed, (o, comp) => {
    if (comp.name !== "VTODO") return false;
    o.listId = l.id;
    if (o.pos == null) o.pos = items.reduce((m, x) => Math.max(m, Number(x.pos) || 0), 0) + 1;
    applyTodo(o, comp); return true;
  });
}

async function syncNotes(c: Client, sp: string, colls: Coll[]) {
  const d = H().doc(sp, "notes");
  const notes = list(d, "notes");
  const live = new Set(colls.map((x) => x.href));
  for (const n of notes.filter((x) => x.davColl && !live.has(x.davColl))) dropId(notes, n.id);
  if (colls[0]) for (const n of notes.filter((x) => !x.davColl)) n.davColl = colls[0].href;
  for (const coll of colls) {
    const mine = notes.filter((x) => x.davColl === coll.href);
    const pushed = await push(c, coll.href, notes, mine, (o) => calendar(noteLines(o, list(d, "labels"))));
    await pull(c, coll.href, notes, (o) => o.davColl === coll.href, pushed, (o, comp) => {
      if (comp.name !== "VJOURNAL") return false;
      o.davColl = coll.href;
      applyNote(o, comp, (name) => {
        const ls = list(d, "labels");
        const found = ls.find((x) => !x.deleted && String(x.name).toLowerCase() === name.toLowerCase());
        if (found) return found.id;
        const nl = { id: uid(), name: name.slice(0, 60), created: now(), updated: now() };
        ls.push(nl); return nl.id;
      });
      return true;
    });
  }
}
