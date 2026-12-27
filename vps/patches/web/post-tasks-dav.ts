// Post: Tasks & Notes over CalDAV (see vps/patches/web/patch-tasks-dav.mjs in the Post repository).
//
// Tasks & Notes keeps reminders and notes as JSON files in Mailflare Drive ("Tasks & Notes/Reminders.json" and
// "Notes.json", plus the shared "Tasks & Notes (Family)" folder), merged item by item on `updated` by every app (web,
// Post for Windows, Post Calendar). This serves them in the user's calendar home so any CalDAV app can sync them:
//   /dav/calendars/<user>/tn-<space>-l-<listId>/   one reminders list, as VTODO (Tasks.org, Thunderbird, Apple Reminders…)
//   /dav/calendars/<user>/tn-<space>-notes/        the space's notes, as VJOURNAL (jtx Board and others)
// A list made in an app (MKCALENDAR) is kept under the name the app chose. Writes read the latest files, change one item,
// upload a new file and remove the older copies, exactly as the apps save, so nothing is lost when both edit at once.
// Properties the document has no field for (alarms, categories of a task, X- properties) are kept on the item and written
// back, so a round trip through Post doesn't strip what another app added.
import { createHash } from "node:crypto";
import { createSession, deleteSession } from "@/lib/auth/session";
import { parseIcsDate, unescapeText } from "@/lib/calendar/invite";
import { readBodyText } from "./body";
import { collection, el, etagListed, etagMatches, href, NS, precondition, readXmlBody, selectProps, text, wantedProps, XML_HEADERS, BASE_HEADERS, type Property } from "./common";
import { firstProp, readComponent, type Component } from "./content-lines";
import type { DavElement } from "./xml";
import { escapeXml, multistatus, type DavResponse } from "./xml-writer";

type Json = Record<string, any>;
type Auth = { userId: string; keyId: string; user: { email: string; name: string; timeZone?: string | null; driveEnabled?: boolean } };
type Space = "my" | "fam";
type Kind = "reminders" | "notes";

const MY_FOLDER = "Tasks & Notes";
const FAM_FOLDER = "Tasks & Notes (Family)";
const FILES: Record<Kind, string> = { reminders: "Reminders.json", notes: "Notes.json" };
const MAX_PUT = 1024 * 1024;
const MEMBER = /^[A-Za-z0-9._~@+=-]{1,200}\.ics$/;
const COLL_NAME = /^[A-Za-z0-9._~@+=-]{1,200}$/;
const PRIVILEGES = ["read", "write", "write-content", "write-properties", "bind", "unbind", "read-current-user-privilege-set"];

// ---------------------------------------------------------------------------------------------------------------------
// Drive, through the app's own API (the same calls the apps make), with a session kept per user.
// ---------------------------------------------------------------------------------------------------------------------

const sessions = new Map<string, { token: string; at: number }>();
const SESSION_TTL = 50 * 60_000;

async function sessionToken(env: CloudflareEnv, userId: string, fresh: boolean): Promise<string> {
	const held = sessions.get(userId);
	if (held && !fresh && Date.now() - held.at < SESSION_TTL) return held.token;
	if (held) await deleteSession(env, held.token).catch(() => undefined);
	const token = await createSession(env, userId);
	sessions.set(userId, { token, at: Date.now() });
	return token;
}

class DriveError extends Error {
	constructor(message: string, readonly status: number) { super(message); }
}

async function drive(env: CloudflareEnv, userId: string, method: string, path: string, body?: Json | Uint8Array, raw = false): Promise<any> {
	const base = `http://127.0.0.1:${process.env.PORT ?? 3000}`;
	for (let attempt = 0; attempt < 2; attempt++) {
		const token = await sessionToken(env, userId, attempt > 0);
		const headers: Record<string, string> = { Authorization: `Bearer ${token}`, Accept: "application/json" };
		let payload: BodyInit | undefined;
		if (body instanceof Uint8Array) { headers["Content-Type"] = "application/octet-stream"; payload = body as unknown as BodyInit; }
		else if (body !== undefined) { headers["Content-Type"] = "application/json"; payload = JSON.stringify(body); }
		const res = await fetch(base + path, { method, headers, body: payload });
		if (res.status === 401 && attempt === 0) continue;
		if (!res.ok) {
			const detail = await res.json().then((b) => (b as Json)?.error).catch(() => undefined);
			throw new DriveError(detail || `Drive answered ${res.status}`, res.status);
		}
		return raw ? res.text() : res.json();
	}
	throw new DriveError("Drive refused the session", 401);
}

type Item = { id: string; name: string; kind: string; trashedAt?: string | null; updatedAt?: string; parentId?: string | null };
const listItems = async (env: CloudflareEnv, userId: string, query: string): Promise<Item[]> => ((await drive(env, userId, "GET", `/api/drive/items${query}`)).items ?? []) as Item[];
const pickFolder = (items: Item[], name: string) => items.filter((i) => i.kind === "folder" && i.name === name && !i.trashedAt).sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))[0] ?? null;

/** The spaces' folders: yours (made when first written) and the family's if it has been shared with you. */
async function spaces(env: CloudflareEnv, userId: string, create: boolean): Promise<Partial<Record<Space, string>>> {
	const root = await listItems(env, userId, "");
	let mine = pickFolder(root, MY_FOLDER);
	if (!mine && create) mine = (await drive(env, userId, "POST", "/api/drive/items", { name: MY_FOLDER, parentId: null })).item as Item;
	const shared = await listItems(env, userId, "?view=shared").catch(() => [] as Item[]);
	const fam = pickFolder([...shared, ...root], FAM_FOLDER);
	return { ...(mine ? { my: mine.id } : {}), ...(fam ? { fam: fam.id } : {}) };
}

const empty = (kind: Kind): Json => (kind === "notes" ? { v: 1, notes: [], labels: [] } : { v: 1, lists: [], items: [] });

/** The apps' merge: newer `updated` wins per item, unknown fields kept. */
function merge(local: Json, remote: Json | null): Json {
	if (!remote) return local;
	for (const coll of ["notes", "labels", "lists", "items"]) {
		const r = Array.isArray(remote[coll]) ? remote[coll] : null;
		if (!r) continue;
		const l: Json[] = Array.isArray(local[coll]) ? local[coll] : (local[coll] = []);
		const byId = new Map(l.map((o) => [String(o.id), o]));
		for (const ro of r) {
			if (!ro || !ro.id) continue;
			const lo = byId.get(String(ro.id));
			if (!lo) { const copy = JSON.parse(JSON.stringify(ro)); l.push(copy); byId.set(String(ro.id), copy); }
			else if ((Number(ro.updated) || 0) > (Number(lo.updated) || 0)) { for (const k of Object.keys(lo)) delete lo[k]; Object.assign(lo, JSON.parse(JSON.stringify(ro))); }
		}
	}
	return local;
}

type Doc = { doc: Json; fileIds: string[]; folder: string };
const docCache = new Map<string, { sig: string; doc: Json }>();

async function readDoc(env: CloudflareEnv, userId: string, folder: string, kind: Kind): Promise<Doc> {
	const files = (await listItems(env, userId, `?parent=${encodeURIComponent(folder)}`)).filter((i) => i.kind === "file" && i.name === FILES[kind] && !i.trashedAt);
	const sig = files.map((f) => `${f.id}@${f.updatedAt}`).sort().join(",");
	const key = `${userId}:${folder}:${kind}`;
	const cached = docCache.get(key);
	if (cached && cached.sig === sig) return { doc: JSON.parse(JSON.stringify(cached.doc)), fileIds: files.map((f) => f.id), folder };
	const doc = empty(kind);
	let all = true;
	for (const f of files) {
		try { merge(doc, JSON.parse(await drive(env, userId, "GET", `/api/drive/items/${encodeURIComponent(f.id)}/content`, undefined, true))); }
		catch { all = false; }
	}
	if (all) docCache.set(key, { sig, doc: JSON.parse(JSON.stringify(doc)) });
	return { doc, fileIds: files.map((f) => f.id), folder };
}

/** Saves as the apps do: merge with the latest, upload a new file, remove the older copies. */
async function writeDoc(env: CloudflareEnv, userId: string, folder: string, kind: Kind, change: (doc: Json) => void): Promise<Json> {
	const latest = await readDoc(env, userId, folder, kind);
	change(latest.doc);
	const bytes = new TextEncoder().encode(JSON.stringify(latest.doc));
	const start = await drive(env, userId, "POST", "/api/drive/upload", { name: FILES[kind], size: bytes.byteLength, contentType: "application/json", parentId: folder });
	if (!start.complete) {
		await drive(env, userId, "PUT", `/api/drive/upload/${encodeURIComponent(start.id)}?part=1`, bytes);
		await drive(env, userId, "POST", `/api/drive/upload/${encodeURIComponent(start.id)}`);
	}
	for (const id of latest.fileIds) {
		await drive(env, userId, "PATCH", `/api/drive/items/${encodeURIComponent(id)}`, { trashed: true }).catch(() => undefined);
		await drive(env, userId, "DELETE", `/api/drive/items/${encodeURIComponent(id)}`).catch(() => undefined);
	}
	docCache.delete(`${userId}:${folder}:${kind}`);
	return latest.doc;
}

const live = (o: Json) => !o.deleted;
const newId = () => Array.from(crypto.getRandomValues(new Uint8Array(12)), (b) => b.toString(16).padStart(2, "0")).join("");
const later = (old: Json | undefined) => Math.max(Date.now(), (Number(old?.updated) || 0) + 1);
const hash = (value: unknown) => createHash("sha1").update(JSON.stringify(value)).digest("hex").slice(0, 20);

// ---------------------------------------------------------------------------------------------------------------------
// iCalendar
// ---------------------------------------------------------------------------------------------------------------------

const escapeText = (s: string) => s.replace(/\\/g, "\\\\").replace(/;/g, "\\;").replace(/,/g, "\\,").replace(/\r?\n/g, "\\n");

/** Folds a content line at 75 octets (RFC 5545 3.1), never inside a UTF-8 sequence. */
function fold(line: string): string {
	const bytes = new TextEncoder().encode(line);
	if (bytes.length <= 75) return line;
	const out: string[] = [];
	let cur = "";
	let size = 0;
	for (const ch of line) {
		const n = new TextEncoder().encode(ch).length;
		if (size + n > (out.length ? 74 : 75)) { out.push(cur); cur = ""; size = 0; }
		cur += ch; size += n;
	}
	out.push(cur);
	return out.join("\r\n ");
}

const utc = (ms: number) => new Date(ms).toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, "");

function localDate(ms: number, zone: string): string {
	const parts = new Intl.DateTimeFormat("en-CA", { timeZone: zone, year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(new Date(ms));
	const get = (t: string) => parts.find((p) => p.type === t)?.value ?? "00";
	return `${get("year")}${get("month")}${get("day")}`;
}

/** A date-only due date becomes 9:00 that day in the user's zone (the apps' reminders have a time). */
function dateAt9(yyyymmdd: string, zone: string): number | null {
	return parseIcsDate({ name: "DUE", params: { TZID: zone }, value: `${yyyymmdd}T090000` }, zone)?.date.getTime() ?? null;
}

const REPEAT_TO_RRULE: Record<string, string> = { daily: "FREQ=DAILY", weekly: "FREQ=WEEKLY", biweekly: "FREQ=WEEKLY;INTERVAL=2", monthly: "FREQ=MONTHLY", yearly: "FREQ=YEARLY" };
function rruleToRepeat(rule: string | undefined): { repeat: string; exact: boolean } {
	if (!rule) return { repeat: "never", exact: true };
	const parts = Object.fromEntries(rule.toUpperCase().split(";").map((p) => p.split("=") as [string, string]));
	const interval = Number(parts.INTERVAL ?? 1);
	const simple = Object.keys(parts).every((k) => ["FREQ", "INTERVAL", "WKST"].includes(k));
	const map: Record<string, string> = { DAILY: "daily", WEEKLY: interval === 2 ? "biweekly" : "weekly", MONTHLY: "monthly", YEARLY: "yearly" };
	const repeat = map[parts.FREQ] ?? "never";
	return { repeat, exact: simple && repeat !== "never" && (interval === 1 || (parts.FREQ === "WEEKLY" && interval === 2)) };
}
// Post 3 (highest) … 1; iCalendar 1 (highest) … 9, 0 for none.
const toIcsPriority = (p: number) => (p >= 3 ? 1 : p === 2 ? 5 : p === 1 ? 9 : 0);
const fromIcsPriority = (p: number) => (!p ? 0 : p <= 4 ? 3 : p === 5 ? 2 : 1);

const TODO_FIELDS = new Set(["UID", "DTSTAMP", "CREATED", "LAST-MODIFIED", "SUMMARY", "DESCRIPTION", "DUE", "PRIORITY", "STATUS", "COMPLETED", "PERCENT-COMPLETE", "RRULE", "SEQUENCE"]);
const NOTE_FIELDS = new Set(["UID", "DTSTAMP", "CREATED", "LAST-MODIFIED", "SUMMARY", "DESCRIPTION", "DTSTART", "CATEGORIES", "CLASS", "SEQUENCE", "STATUS"]);

/** The lines and nested components of a component that the document has no field for, kept as they came. */
function extras(component: Component, known: Set<string>, keepRrule: boolean): { lines: string[]; children: string[] } {
	const lines = component.props.filter((p) => !known.has(p.name) || (p.name === "RRULE" && keepRrule)).map((p) => p.raw);
	const children = component.children.map(function render(c: Component): string {
		return [`BEGIN:${c.name}`, ...c.props.map((p) => p.raw), ...c.children.map(render), `END:${c.name}`].join("\r\n");
	});
	return { lines, children };
}

function calendar(inner: string[]): string {
	return ["BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//Post//Tasks & Notes//EN", ...inner, "END:VCALENDAR", ""].map((l) => (l.includes("\r\n") ? l : fold(l))).join("\r\n");
}

function todoIcs(item: Json, zone: string): string {
	const extra = (item.davExtra ?? { lines: [], children: [] }) as { lines: string[]; children: string[] };
	// An RRULE Post couldn't express is written back as it came while the reminder still repeats the same way.
	const kept = extra.lines.find((l) => /^RRULE[:;]/i.test(l));
	const keptRrule = kept && rruleToRepeat(kept.slice(kept.indexOf(":") + 1)).repeat === (item.repeat || "never") ? kept : undefined;
	const lines = [
		"BEGIN:VTODO",
		`UID:${escapeText(String(item.davUid ?? item.id))}`,
		`DTSTAMP:${utc(Number(item.updated) || Date.now())}`,
		...(item.created ? [`CREATED:${utc(Number(item.created))}`] : []),
		`LAST-MODIFIED:${utc(Number(item.updated) || Date.now())}`,
		`SUMMARY:${escapeText(String(item.title ?? ""))}`,
		...(item.notes ? [`DESCRIPTION:${escapeText(String(item.notes))}`] : []),
		...(item.due != null && item.due !== "" ? [item.dueAllDay ? `DUE;VALUE=DATE:${localDate(Number(item.due), zone)}` : `DUE:${utc(Number(item.due))}`] : []),
		...(Number(item.priority) ? [`PRIORITY:${toIcsPriority(Number(item.priority))}`] : []),
		`STATUS:${item.done ? "COMPLETED" : "NEEDS-ACTION"}`,
		...(item.done ? [`COMPLETED:${utc(Number(item.doneAt) || Number(item.updated) || Date.now())}`, "PERCENT-COMPLETE:100"] : []),
		...(item.repeat && item.repeat !== "never" && REPEAT_TO_RRULE[item.repeat] && !keptRrule ? [`RRULE:${REPEAT_TO_RRULE[item.repeat]}`] : []),
		...extra.lines.filter((l) => !/^RRULE[:;]/i.test(l) || l === keptRrule),
		...extra.children,
		"END:VTODO",
	];
	return calendar(lines);
}

function noteIcs(note: Json, labels: Json[]): string {
	const text = String(note.text ?? "");
	const all = text.split(/\r?\n/);
	const first = all.findIndex((l) => l.trim());
	const summary = first >= 0 ? all[first].trim() : "";
	const rest = first >= 0 ? all.slice(first + 1).join("\n").replace(/^\n+/, "") : "";
	const names = (Array.isArray(note.labels) ? note.labels : []).map((id: string) => labels.find((l) => l.id === id && live(l))?.name).filter(Boolean) as string[];
	const extra = (note.davExtra ?? { lines: [], children: [] }) as { lines: string[]; children: string[] };
	const lines = [
		"BEGIN:VJOURNAL",
		`UID:${escapeText(String(note.davUid ?? note.id))}`,
		`DTSTAMP:${utc(Number(note.updated) || Date.now())}`,
		...(note.created ? [`CREATED:${utc(Number(note.created))}`, `DTSTART:${utc(Number(note.created))}`] : []),
		`LAST-MODIFIED:${utc(Number(note.updated) || Date.now())}`,
		`SUMMARY:${escapeText(summary)}`,
		...(rest ? [`DESCRIPTION:${escapeText(rest)}`] : []),
		...(names.length ? [`CATEGORIES:${names.map(escapeText).join(",")}`] : []),
		...(note.private ? ["CLASS:PRIVATE"] : []),
		"STATUS:FINAL",
		...extra.lines,
		...extra.children,
		"END:VJOURNAL",
	];
	return calendar(lines);
}

const textOf = (c: Component, name: string) => { const p = firstProp(c, name); return p ? unescapeText(p.value) : undefined; };

/** CATEGORIES values: comma-separated, each escaped; several CATEGORIES lines add up. */
function categories(c: Component): string[] {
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

// ---------------------------------------------------------------------------------------------------------------------
// The collections
// ---------------------------------------------------------------------------------------------------------------------

type Coll = { name: string; sp: Space; folder: string; kind: Kind; listId?: string; list?: Json; doc: Json };

const collName = (sp: Space, kind: Kind, list?: Json) => (kind === "notes" ? `tn-${sp}-notes` : list?.davName ? String(list.davName) : `tn-${sp}-l-${list?.id}`);
const memberName = (o: Json) => (o.davName ? String(o.davName) : `${o.id}.ics`);
const etagOf = (o: Json) => `"${hash([o.updated, o.id, o.deleted ?? false, o.title ?? o.text, o.done ?? null])}"`;

async function collections(env: CloudflareEnv, userId: string, sp: Partial<Record<Space, string>>): Promise<Coll[]> {
	const out: Coll[] = [];
	for (const space of ["my", "fam"] as Space[]) {
		const folder = sp[space];
		if (!folder) continue;
		const rem = await readDoc(env, userId, folder, "reminders");
		for (const list of (rem.doc.lists ?? []).filter(live).sort((a: Json, b: Json) => (Number(a.pos) || 0) - (Number(b.pos) || 0))) {
			out.push({ name: collName(space, "reminders", list), sp: space, folder, kind: "reminders", listId: String(list.id), list, doc: rem.doc });
		}
		const notes = await readDoc(env, userId, folder, "notes");
		out.push({ name: collName(space, "notes"), sp: space, folder, kind: "notes", doc: notes.doc });
	}
	return out;
}

const members = (c: Coll): Json[] => (c.kind === "notes" ? (c.doc.notes ?? []) : (c.doc.items ?? []).filter((i: Json) => String(i.listId) === c.listId)).filter(live);
const ctagOf = (c: Coll) => hash([c.list ?? null, (c.kind === "notes" ? c.doc.notes : (c.doc.items ?? []).filter((i: Json) => String(i.listId) === c.listId)).map((o: Json) => [o.id, o.updated, !!o.deleted]), c.kind === "notes" ? (c.doc.labels ?? []).map((l: Json) => [l.id, l.updated]) : null]);

const base = (userId: string) => `/dav/calendars/${userId}/`;
const privilegeSet = () => el(NS.dav, "current-user-privilege-set", PRIVILEGES.map((name) => `<D:privilege><D:${name}/></D:privilege>`).join(""));

function collProps(c: Coll, userId: string): Property[] {
	const principal = `/dav/principals/${userId}/`;
	const comp = c.kind === "notes" ? "VJOURNAL" : "VTODO";
	const family = c.sp === "fam" ? " (Family)" : "";
	const display = c.kind === "notes" ? (c.sp === "fam" ? "Family notes" : "Notes") : String(c.list?.name || "Reminders") + family;
	const ctag = ctagOf(c);
	return [
		{ ns: NS.dav, name: "resourcetype", value: () => collection(el(NS.caldav, "calendar")) },
		{ ns: NS.dav, name: "displayname", value: () => el(NS.dav, "displayname", escapeXml(display)) },
		{ ns: NS.dav, name: "owner", value: () => el(NS.dav, "owner", href(principal)) },
		{ ns: NS.dav, name: "current-user-principal", value: () => el(NS.dav, "current-user-principal", href(principal)) },
		{ ns: NS.dav, name: "current-user-privilege-set", value: privilegeSet },
		{ ns: NS.dav, name: "supported-report-set", value: () => el(NS.dav, "supported-report-set", ["C:calendar-query", "C:calendar-multiget"].map((r) => `<D:supported-report><D:report><${r}/></D:report></D:supported-report>`).join("")) },
		{ ns: NS.cs, name: "getctag", value: () => el(NS.cs, "getctag", ctag) },
		{ ns: NS.caldav, name: "supported-calendar-component-set", value: () => el(NS.caldav, "supported-calendar-component-set", `<C:comp name="${comp}"/>`) },
		{ ns: NS.caldav, name: "calendar-description", value: () => el(NS.caldav, "calendar-description", escapeXml(`Tasks & Notes${family} from Mailflare Drive`)) },
		{ ns: NS.caldav, name: "supported-calendar-data", value: () => el(NS.caldav, "supported-calendar-data", `<C:calendar-data content-type="text/calendar" version="2.0"/>`) },
		{ ns: NS.caldav, name: "max-resource-size", value: () => el(NS.caldav, "max-resource-size", String(MAX_PUT)) },
		{ ns: NS.apple, name: "calendar-color", value: () => el(NS.apple, "calendar-color", escapeXml(String(c.list?.color || (c.kind === "notes" ? "#F4B400" : "#FF6D00")))) },
		{ ns: NS.apple, name: "calendar-order", value: () => el(NS.apple, "calendar-order", String(Math.round(Number(c.list?.pos) || 0) + (c.kind === "notes" ? 1000 : 1))) },
	];
}

function memberProps(c: Coll, o: Json, zone: string): Property[] {
	const body = () => (c.kind === "notes" ? noteIcs(o, c.doc.labels ?? []) : todoIcs(o, zone));
	return [
		{ ns: NS.dav, name: "getetag", value: () => el(NS.dav, "getetag", escapeXml(etagOf(o))) },
		{ ns: NS.dav, name: "getcontenttype", value: () => el(NS.dav, "getcontenttype", "text/calendar; charset=utf-8; component=" + (c.kind === "notes" ? "VJOURNAL" : "VTODO")) },
		{ ns: NS.dav, name: "getlastmodified", value: () => el(NS.dav, "getlastmodified", new Date(Number(o.updated) || Date.now()).toUTCString()) },
		{ ns: NS.dav, name: "resourcetype", value: () => el(NS.dav, "resourcetype") },
		{ ns: NS.dav, name: "getcontentlength", heavy: true, value: () => el(NS.dav, "getcontentlength", String(new TextEncoder().encode(body()).byteLength)) },
		{ ns: NS.caldav, name: "calendar-data", heavy: true, value: () => el(NS.caldav, "calendar-data", escapeXml(body())) },
	];
}

/** The home set's extra children, for PROPFIND Depth 1 on /dav/calendars/<user>/. */
export async function postTasksHome(env: CloudflareEnv, auth: Auth, wanted: DavElement | undefined): Promise<DavResponse[]> {
	if (auth.user.driveEnabled === false) return [];
	try {
		const colls = await collections(env, auth.userId, await spaces(env, auth.userId, false));
		return Promise.all(colls.map((c) => selectProps(wanted, { href: base(auth.userId) + c.name + "/", props: collProps(c, auth.userId) })));
	} catch (error) {
		console.warn("Tasks & Notes over CalDAV: listing failed", error);
		return [];
	}
}

/** The collection a path's name points to, or null. */
const find = (colls: Coll[], name: string) => colls.find((c) => c.name === name) ?? null;

/**
 * Requests for Tasks & Notes collections in the calendar home: `tn-…` names, names of lists made by apps, and
 * MKCALENDAR of a new one. Null for everything else, which the calendar code answers as before.
 */
export async function postTasksDav(request: Request, env: CloudflareEnv, pathname: string, auth: Auth): Promise<Response | null> {
	let segments: string[];
	try { segments = pathname.split("/").filter(Boolean).map(decodeURIComponent); } catch { return null; }
	if (segments[0] !== "dav" || segments[1] !== "calendars" || segments[2] !== auth.userId || segments.length < 4 || segments.length > 5) return null;
	const name = segments[3];
	if (name === "default") return null;
	if (auth.user.driveEnabled === false) return name.startsWith("tn-") ? text(403, "Drive is turned off for this account") : null;
	const zone = auth.user.timeZone || "UTC";
	try {
		const method = request.method.toUpperCase();
		const sp = await spaces(env, auth.userId, method === "MKCALENDAR" || method === "MKCOL");
		const colls = await collections(env, auth.userId, sp);
		const coll = find(colls, name);

		if (method === "MKCALENDAR" || method === "MKCOL") {
			if (segments.length !== 4) return text(403, "Not here");
			if (coll || !COLL_NAME.test(name)) return text(405, "Already exists");
			const body = await readXmlBody(request);
			if (body instanceof Response) return body;
			const display = body ? findText(body, NS.dav, "displayname") : null;
			const color = body ? findText(body, NS.apple, "calendar-color") : null;
			const comps = body ? findAll(body, NS.caldav, "comp").map((c) => (c.attrs.name ?? "").toUpperCase()) : [];
			if (comps.length && !comps.includes("VTODO")) return precondition(403, "supported-calendar-component", "C");
			const folder = sp.my!;
			await writeDoc(env, auth.userId, folder, "reminders", (doc) => {
				const lists: Json[] = doc.lists ?? (doc.lists = []);
				const pos = lists.reduce((m, l) => Math.max(m, Number(l.pos) || 0), 0) + 1;
				lists.push({ id: newId(), name: display || "Reminders", pos, davName: name, ...(color ? { color: color.slice(0, 7) } : {}), created: Date.now(), updated: Date.now() });
			});
			return new Response(null, { status: 201, headers: BASE_HEADERS });
		}
		if (!coll) return name.startsWith("tn-") ? text(404, "Not found") : null;

		if (segments.length === 4) return await collectionRequest(request, env, auth, coll, zone);
		const member = segments[4];
		if (!MEMBER.test(member)) return text(400, "Invalid resource name");
		return await memberRequest(request, env, auth, coll, member, zone);
	} catch (error) {
		console.warn("Tasks & Notes over CalDAV failed", error);
		return text(error instanceof DriveError && error.status === 403 ? 403 : 502, "Tasks & Notes couldn't reach Mailflare Drive");
	}
}

function findAll(root: DavElement, ns: string, name: string): DavElement[] {
	const out: DavElement[] = [];
	(function walk(e: DavElement) { if (e.ns === ns && e.name === name) out.push(e); e.children.forEach(walk); })(root);
	return out;
}
const findText = (root: DavElement, ns: string, name: string) => findAll(root, ns, name)[0]?.text?.trim() || null;

async function collectionRequest(request: Request, env: CloudflareEnv, auth: Auth, c: Coll, zone: string): Promise<Response> {
	const method = request.method.toUpperCase();
	const path = base(auth.userId) + c.name + "/";
	if (method === "PROPFIND") {
		const depth = request.headers.get("Depth")?.trim().toLowerCase() ?? "infinity";
		if (depth !== "0" && depth !== "1") return precondition(403, "propfind-finite-depth");
		const body = await readXmlBody(request);
		if (body instanceof Response) return body;
		const wanted = body ? wantedProps(body) : undefined;
		const out = [await selectProps(wanted, { href: path, props: collProps(c, auth.userId) })];
		if (depth === "1") for (const o of members(c)) out.push(await selectProps(wanted, { href: path + memberName(o), props: memberProps(c, o, zone) }));
		return new Response(multistatus(out), { status: 207, headers: XML_HEADERS });
	}
	if (method === "REPORT") {
		const body = await readXmlBody(request);
		if (body instanceof Response) return body;
		if (!body) return text(400, "A REPORT needs a request body");
		const wanted = wantedProps(body);
		if (body.ns === NS.dav && body.name === "sync-collection") return precondition(403, "valid-sync-token");
		if (body.ns !== NS.caldav || !["calendar-query", "calendar-multiget"].includes(body.name)) return precondition(403, "supported-report");
		let list = members(c);
		const out: DavResponse[] = [];
		if (body.name === "calendar-multiget") {
			const wantedNames = body.children.filter((e) => e.ns === NS.dav && e.name === "href").map((e) => e.text.trim());
			for (const h of wantedNames) {
				const nm = decodeURIComponent(h.split("/").filter(Boolean).pop() ?? "");
				const o = list.find((x) => memberName(x) === nm);
				out.push(o ? await selectProps(wanted, { href: path + memberName(o), props: memberProps(c, o, zone) }) : { href: h, status: 404 });
			}
		} else {
			// comp-filter for the other component type matches nothing; a completed filter is honoured, other filters return everything (clients filter again).
			const comps = findAll(body, NS.caldav, "comp-filter").map((e) => (e.attrs.name ?? "").toUpperCase()).filter((n) => n !== "VCALENDAR");
			const mine = c.kind === "notes" ? "VJOURNAL" : "VTODO";
			if (comps.length && !comps.includes(mine)) list = [];
			const completed = findAll(body, NS.caldav, "prop-filter").find((e) => (e.attrs.name ?? "").toUpperCase() === "COMPLETED");
			if (completed && c.kind === "reminders" && completed.children.some((e) => e.name === "is-not-defined")) list = list.filter((o) => !o.done);
			const status = findAll(body, NS.caldav, "prop-filter").find((e) => (e.attrs.name ?? "").toUpperCase() === "STATUS");
			if (status && c.kind === "reminders") {
				const match = status.children.find((e) => e.name === "text-match");
				if (match && match.text.trim().toUpperCase() === "COMPLETED") list = list.filter((o) => (match.attrs["negate-condition"] === "yes" ? !o.done : o.done));
			}
			for (const o of list) out.push(await selectProps(wanted, { href: path + memberName(o), props: memberProps(c, o, zone) }));
		}
		return new Response(multistatus(out), { status: 207, headers: XML_HEADERS });
	}
	if (method === "PROPPATCH") {
		const body = await readXmlBody(request);
		if (body instanceof Response) return body;
		const display = body ? findText(body, NS.dav, "displayname") : null;
		const color = body ? findText(body, NS.apple, "calendar-color") : null;
		const done: string[] = [];
		if (c.kind === "reminders" && (display || color)) {
			await writeDoc(env, auth.userId, c.folder, "reminders", (doc) => {
				const l = (doc.lists ?? []).find((x: Json) => String(x.id) === c.listId);
				if (!l) return;
				if (display) l.name = display.replace(/ \(Family\)$/, "").slice(0, 200);
				if (color && /^#[0-9A-Fa-f]{6}/.test(color)) l.color = color.slice(0, 7);
				l.updated = later(l);
			});
		}
		if (display) done.push(el(NS.dav, "displayname"));
		if (color) done.push(el(NS.apple, "calendar-color"));
		const others = body ? findAll(body, NS.dav, "prop").flatMap((p) => p.children).filter((e) => !(e.ns === NS.dav && e.name === "displayname") && !(e.ns === NS.apple && e.name === "calendar-color")) : [];
		const res: DavResponse = { href: path, propstats: [...(done.length ? [{ status: 200, props: done }] : []), ...(others.length ? [{ status: 403, props: others.map((e) => `<${e.name} xmlns="${escapeXml(e.ns)}"/>`) }] : [])] };
		if (!res.propstats.length) res.propstats.push({ status: 200, props: [] });
		return new Response(multistatus([res]), { status: 207, headers: XML_HEADERS });
	}
	if (method === "DELETE") {
		if (c.kind === "notes") return text(403, "Notes can't be deleted as a whole");
		await writeDoc(env, auth.userId, c.folder, "reminders", (doc) => {
			const now = Date.now();
			for (const l of doc.lists ?? []) if (String(l.id) === c.listId) { l.deleted = true; l.updated = later(l); }
			for (const i of doc.items ?? []) if (String(i.listId) === c.listId && !i.deleted) { i.deleted = true; i.updated = Math.max(now, (Number(i.updated) || 0) + 1); }
		});
		return new Response(null, { status: 204, headers: BASE_HEADERS });
	}
	if (method === "GET" || method === "HEAD") return text(405, "A collection has no body");
	return text(405, "Method not allowed", { Allow: "OPTIONS, PROPFIND, PROPPATCH, REPORT, DELETE, MKCALENDAR" });
}

async function memberRequest(request: Request, env: CloudflareEnv, auth: Auth, c: Coll, name: string, zone: string): Promise<Response> {
	const method = request.method.toUpperCase();
	const existing = members(c).find((o) => memberName(o) === name);
	if (method === "GET" || method === "HEAD") {
		if (!existing) return text(404, "Not found");
		const body = c.kind === "notes" ? noteIcs(existing, c.doc.labels ?? []) : todoIcs(existing, zone);
		const etag = etagOf(existing);
		const headers = { ...BASE_HEADERS, ETag: etag, "Last-Modified": new Date(Number(existing.updated) || Date.now()).toUTCString() };
		const inm = request.headers.get("If-None-Match");
		if (inm && etagListed(inm, etag)) return new Response(null, { status: 304, headers });
		return new Response(method === "HEAD" ? null : body, { status: 200, headers: { ...headers, "Content-Type": "text/calendar; charset=utf-8" } });
	}
	if (method === "PROPFIND") {
		if (!existing) return text(404, "Not found");
		const body = await readXmlBody(request);
		if (body instanceof Response) return body;
		const wanted = body ? wantedProps(body) : undefined;
		return new Response(multistatus([await selectProps(wanted, { href: base(auth.userId) + c.name + "/" + name, props: memberProps(c, existing, zone) })]), { status: 207, headers: XML_HEADERS });
	}
	const ifMatch = request.headers.get("If-Match");
	const ifNoneMatch = request.headers.get("If-None-Match");
	if (ifMatch && (!existing || !etagMatches(ifMatch, etagOf(existing)))) return text(412, "Precondition failed");
	if (ifNoneMatch?.trim() === "*" && existing) return text(412, "Precondition failed");

	if (method === "DELETE") {
		if (!existing) return text(404, "Not found");
		await writeDoc(env, auth.userId, c.folder, c.kind, (doc) => {
			const arr: Json[] = c.kind === "notes" ? doc.notes ?? [] : doc.items ?? [];
			const o = arr.find((x) => String(x.id) === String(existing.id));
			if (o) { o.deleted = true; o.updated = later(o); }
		});
		return new Response(null, { status: 204, headers: BASE_HEADERS });
	}
	if (method !== "PUT") return text(405, "Method not allowed", { Allow: "OPTIONS, GET, HEAD, PUT, DELETE, PROPFIND" });

	const raw = await readBodyText(request, MAX_PUT);
	if (raw === null) return precondition(403, "max-resource-size", "C");
	const cal = readComponent(raw, "VCALENDAR");
	const want = c.kind === "notes" ? "VJOURNAL" : "VTODO";
	const comp = cal?.children.find((x) => x.name === want);
	if (!cal || !comp) return cal ? precondition(403, "supported-calendar-component", "C") : precondition(403, "valid-calendar-data", "C");
	const uid = textOf(comp, "UID") || newId();

	let saved: Json | undefined;
	await writeDoc(env, auth.userId, c.folder, c.kind, (doc) => {
		const arr: Json[] = c.kind === "notes" ? doc.notes ?? (doc.notes = []) : doc.items ?? (doc.items = []);
		let o = existing ? arr.find((x) => String(x.id) === String(existing.id)) : undefined;
		const fresh = !o;
		if (!o) {
			o = { id: newId(), created: Date.now() };
			if (name !== `${o.id}.ics`) o.davName = name;
			arr.push(o);
		}
		if (uid !== o.id) o.davUid = uid; else delete o.davUid;
		if (c.kind === "reminders") applyTodo(o, comp, zone, c.listId!, fresh, arr);
		else applyNote(o, comp, doc);
		o.updated = later(o);
		delete o.deleted;
		saved = o;
	});
	return new Response(null, { status: existing ? 204 : 201, headers: { ...BASE_HEADERS, ETag: etagOf(saved!) } });
}

function applyTodo(o: Json, comp: Component, zone: string, listId: string, fresh: boolean, items: Json[]) {
	o.listId = listId;
	o.title = textOf(comp, "SUMMARY") ?? "";
	o.notes = textOf(comp, "DESCRIPTION") ?? "";
	const due = firstProp(comp, "DUE") ?? firstProp(comp, "DTSTART");
	if (due) {
		const dateOnly = due.params.VALUE?.toUpperCase() === "DATE" || /^\d{8}$/.test(due.value.trim());
		if (dateOnly) { o.due = dateAt9(due.value.trim().slice(0, 8), zone); o.dueAllDay = true; }
		else { o.due = parseIcsDate(due, zone)?.date.getTime() ?? null; delete o.dueAllDay; }
	} else { o.due = null; delete o.dueAllDay; }
	o.priority = fromIcsPriority(Number(textOf(comp, "PRIORITY") ?? 0) || 0);
	const status = (textOf(comp, "STATUS") ?? "").toUpperCase();
	const completed = firstProp(comp, "COMPLETED");
	const done = status === "COMPLETED" || !!completed || Number(textOf(comp, "PERCENT-COMPLETE") ?? 0) >= 100;
	if (done && !o.done) o.doneAt = (completed && parseIcsDate(completed, zone)?.date.getTime()) || Date.now();
	if (!done) o.doneAt = null;
	o.done = done;
	const rr = rruleToRepeat(firstProp(comp, "RRULE")?.value);
	// The app's own repeats map both ways; an RRULE Post can't express is kept as it came (and repeat set to the nearest).
	o.repeat = rr.repeat;
	o.davExtra = extras(comp, TODO_FIELDS, !rr.exact && rr.repeat !== "never" || (!!firstProp(comp, "RRULE") && rr.repeat === "never"));
	if (fresh) o.pos = items.filter((i) => String(i.listId) === listId).reduce((m, i) => Math.max(m, Number(i.pos) || 0), 0) + 1;
}

function applyNote(o: Json, comp: Component, doc: Json) {
	const summary = (textOf(comp, "SUMMARY") ?? "").trim();
	const desc = textOf(comp, "DESCRIPTION") ?? "";
	o.text = summary ? (desc ? `${summary}\n${desc}` : summary) : desc;
	const cls = (textOf(comp, "CLASS") ?? "").toUpperCase();
	o.private = cls === "PRIVATE" || cls === "CONFIDENTIAL";
	const labels: Json[] = doc.labels ?? (doc.labels = []);
	o.labels = categories(comp).map((nm) => {
		let l = labels.find((x) => live(x) && String(x.name).toLowerCase() === nm.toLowerCase());
		if (!l) { l = { id: newId(), name: nm.slice(0, 100), created: Date.now(), updated: Date.now() }; labels.push(l); }
		return String(l.id);
	});
	o.davExtra = extras(comp, NOTE_FIELDS, false);
}
