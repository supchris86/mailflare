"use client";
// Post: Contacts inside Mailflare Calendar — guests and places from your contacts, real addresses,
// a contact card for each guest, and birthdays/anniversaries on the calendar.
// Added to the Calendar plugin by the Post server image (vps/patches/web).
import { useEffect, useMemo, useRef, useState } from "react";
import { Star as Cake, Mail, MapPin, Phone, UserRound, X } from "@mailflare/plugin-sdk/host/components/icons";
import { Input } from "@mailflare/plugin-sdk/host/design-system";
import { authFetch } from "@mailflare/plugin-sdk/host/lib/auth/client";
import type { CalendarEvent } from "./types";

type Day = { month: number; day: number; year?: number };
export type Person = { id: string; name: string; emails: string[]; phones: string[]; addresses: { label: string; address: string }[]; birthday?: Day; anniversary?: Day };

let cache: Promise<Person[]> | null = null;
function loadPeople(): Promise<Person[]> {
	cache ??= authFetch("/api/post/people")
		.then((r) => (r.ok ? r.json() : { people: [] }))
		.then((d: { people?: Person[] }) => d.people ?? [])
		.catch(() => { cache = null; return []; });
	return cache;
}

export function usePeople(): Person[] {
	const [people, setPeople] = useState<Person[]>([]);
	useEffect(() => { let on = true; void loadPeople().then((p) => { if (on) setPeople(p); }); return () => { on = false; }; }, []);
	return people;
}

const DATE_PREFIX = "contact-date:";
export const isContactDate = (event: Pick<CalendarEvent, "id">) => event.id.startsWith(DATE_PREFIX);
export function personForDate(people: Person[], event: Pick<CalendarEvent, "id">): Person | undefined {
	const id = event.id.slice(DATE_PREFIX.length).split(":").slice(1, -1).join(":");
	return people.find((p) => p.id === id);
}

/** Birthday and anniversary days of contacts between start and end, as all-day events. */
export function contactDateEvents(people: Person[], start: Date, end: Date, birthdayLabel: (name: string, age?: number) => string, anniversaryLabel: (name: string) => string): CalendarEvent[] {
	const out: CalendarEvent[] = [];
	for (const p of people) {
		for (const [kind, d] of [["birthday", p.birthday], ["anniversary", p.anniversary]] as const) {
			if (!d) continue;
			for (let year = start.getFullYear(); year <= end.getFullYear(); year++) {
				const day = new Date(year, d.month - 1, d.day);
				if (day.getMonth() !== d.month - 1 || day < new Date(start.getFullYear(), start.getMonth(), start.getDate()) || day >= end) continue;
				const next = new Date(year, d.month - 1, d.day + 1);
				const age = d.year && year > d.year ? year - d.year : undefined;
				out.push({
					id: `${DATE_PREFIX}${kind}:${p.id}:${year}`, title: kind === "birthday" ? birthdayLabel(p.name, age) : anniversaryLabel(p.name),
					description: "", startsAt: day.toISOString(), endsAt: next.toISOString(), location: "", attendees: "[]",
					color: kind === "birthday" ? "#f59e0b" : "#ec4899", repeat: "none" as CalendarEvent["repeat"], repeatDays: "", repeatAnchorDay: null,
					repeatUntil: null, allDay: true, excludedOccurrences: "[]", reminderMinutes: null,
				});
			}
		}
	}
	return out;
}

const field = "h-9 border-transparent bg-transparent px-2 shadow-none hover:bg-white/60 focus:border-blue-600 focus:bg-white focus:shadow-sm";
const menu = "absolute left-0 right-0 top-full z-30 mt-1 max-h-72 overflow-y-auto rounded-lg border border-neutral-200 bg-white py-1 shadow-lg";
const item = "flex w-full items-start gap-2 px-3 py-2 text-left text-sm hover:bg-neutral-100 focus:bg-neutral-100 focus:outline-none";

function splitGuests(value: string) {
	const parts = value.split(",");
	return { done: parts.slice(0, -1), current: parts[parts.length - 1].trim() };
}

export function GuestInput({ value, onChange, people, placeholder, ariaLabel, onShow }: { value: string; onChange: (v: string) => void; people: Person[]; placeholder: string; ariaLabel: string; onShow: (p: Person) => void }) {
	const [open, setOpen] = useState(false);
	const { done, current } = splitGuests(value);
	const chosen = new Set(done.map((g) => g.trim().toLowerCase()));
	const q = current.toLowerCase();
	const matches = useMemo(() => {
		if (!q) return [];
		const res: { person: Person; email: string }[] = [];
		for (const p of people) for (const email of p.emails) {
			if (chosen.has(email)) continue;
			if (p.name.toLowerCase().includes(q) || email.includes(q)) res.push({ person: p, email });
		}
		return res.slice(0, 8);
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [q, people, value]);
	const pick = (email: string) => { onChange([...done.map((g) => g.trim()).filter(Boolean), email].join(", ") + ", "); setOpen(false); };
	const known = value.split(",").map((g) => g.trim().toLowerCase()).filter(Boolean)
		.map((email) => ({ email, person: people.find((p) => p.emails.includes(email)) }));
	return (
		<div className="relative min-w-0">
			<Input value={value} onChange={(e) => { onChange(e.target.value); setOpen(true); }} onFocus={() => setOpen(true)} onBlur={() => setTimeout(() => setOpen(false), 150)}
				onKeyDown={(e) => { if (e.key === "Enter" && open && matches[0]) { e.preventDefault(); pick(matches[0].email); } if (e.key === "Escape") setOpen(false); }}
				placeholder={placeholder} aria-label={ariaLabel} autoComplete="off" className={field} />
			{open && matches.length > 0 && (
				<div className={menu} role="listbox">
					{matches.map(({ person, email }) => (
						<button key={person.id + email} type="button" role="option" aria-selected={false} className={item} onMouseDown={(e) => e.preventDefault()} onClick={() => pick(email)}>
							<UserRound aria-hidden="true" className="mt-0.5 h-4 w-4 shrink-0 text-neutral-500" />
							<span className="min-w-0"><span className="block truncate font-medium text-neutral-900">{person.name}</span><span className="block truncate text-xs text-neutral-600">{email}</span></span>
						</button>
					))}
				</div>
			)}
			{known.length > 0 && (
				<div className="mt-1 flex flex-wrap gap-1 px-2">
					{known.map(({ email, person }) => person ? (
						<button key={email} type="button" onClick={() => onShow(person)} title={email}
							className="inline-flex max-w-full items-center gap-1 rounded-full bg-neutral-100 px-2 py-0.5 text-xs text-neutral-800 hover:bg-neutral-200">
							<UserRound aria-hidden="true" className="h-3 w-3" /><span className="truncate">{person.name}</span>
						</button>
					) : null)}
				</div>
			)}
		</div>
	);
}

type Suggestion = { kind: "contact" | "place"; title: string; address: string };

export function LocationInput({ value, onChange, people, placeholder, ariaLabel }: { value: string; onChange: (v: string) => void; people: Person[]; placeholder: string; ariaLabel: string }) {
	const [open, setOpen] = useState(false);
	const [places, setPlaces] = useState<Suggestion[]>([]);
	const typed = useRef(false);
	const q = value.trim().toLowerCase();
	useEffect(() => {
		if (!typed.current || q.length < 3) { setPlaces([]); return; }
		const ctrl = new AbortController();
		const timer = setTimeout(() => {
			void authFetch(`/api/post/places?q=${encodeURIComponent(value.trim())}`, { signal: ctrl.signal })
				.then((r) => (r.ok ? r.json() : { places: [] }))
				.then((d: { places?: { name: string; label: string }[] }) => setPlaces((d.places ?? []).map((p) => ({ kind: "place", title: p.name || p.label, address: p.label }))))
				.catch(() => {});
		}, 350);
		return () => { clearTimeout(timer); ctrl.abort(); };
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [q]);
	const contacts = useMemo<Suggestion[]>(() => {
		if (q.length < 2) return [];
		const res: Suggestion[] = [];
		for (const p of people) for (const a of p.addresses)
			if (p.name.toLowerCase().includes(q) || a.address.toLowerCase().includes(q)) res.push({ kind: "contact", title: `${p.name} · ${a.label}`, address: a.address });
		return res.slice(0, 4);
	}, [q, people]);
	const list = [...contacts, ...places.filter((p) => p.address.toLowerCase() !== q)].slice(0, 8);
	const pick = (s: Suggestion) => { typed.current = false; onChange(s.address); setOpen(false); setPlaces([]); };
	return (
		<div className="relative flex min-w-0 items-center gap-1">
			<div className="relative min-w-0 flex-1">
				<Input value={value} onChange={(e) => { typed.current = true; onChange(e.target.value); setOpen(true); }} onFocus={() => setOpen(true)} onBlur={() => setTimeout(() => setOpen(false), 150)}
					onKeyDown={(e) => { if (e.key === "Escape") setOpen(false); }} placeholder={placeholder} aria-label={ariaLabel} autoComplete="off" className={field} />
				{open && list.length > 0 && (
					<div className={menu} role="listbox">
						{list.map((s, i) => (
							<button key={s.kind + s.address + i} type="button" role="option" aria-selected={false} className={item} onMouseDown={(e) => e.preventDefault()} onClick={() => pick(s)}>
								{s.kind === "contact" ? <UserRound aria-hidden="true" className="mt-0.5 h-4 w-4 shrink-0 text-neutral-500" /> : <MapPin aria-hidden="true" className="mt-0.5 h-4 w-4 shrink-0 text-neutral-500" />}
								<span className="min-w-0"><span className="block truncate font-medium text-neutral-900">{s.title}</span>{s.title !== s.address && <span className="block truncate text-xs text-neutral-600">{s.address}</span>}</span>
							</button>
						))}
					</div>
				)}
			</div>
			{value.trim() && (
				<a href={`https://www.openstreetmap.org/search?query=${encodeURIComponent(value.trim())}`} target="_blank" rel="noopener noreferrer" title="Show on map" aria-label="Show on map"
					className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-neutral-600 hover:bg-neutral-100">
					<MapPin aria-hidden="true" className="h-4 w-4" />
				</a>
			)}
		</div>
	);
}

const monthName = (m: number) => new Date(2000, m - 1, 1).toLocaleString(undefined, { month: "long" });

export function ContactCard({ person, onClose }: { person: Person | null; onClose: () => void }) {
	useEffect(() => {
		if (!person) return;
		const key = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); };
		window.addEventListener("keydown", key);
		return () => window.removeEventListener("keydown", key);
	}, [person, onClose]);
	if (!person) return null;
	const row = "flex items-start gap-3 py-1.5 text-sm text-neutral-800";
	return (
		<div className="fixed inset-0 z-50 flex items-center justify-center bg-black/30 p-4" onClick={onClose}>
			<div role="dialog" aria-label={person.name} className="w-full max-w-sm rounded-2xl bg-white p-5 shadow-xl" onClick={(e) => e.stopPropagation()}>
				<div className="mb-3 flex items-center gap-3">
					<div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-blue-100 text-lg font-semibold text-blue-700">{person.name.slice(0, 1).toUpperCase()}</div>
					<h2 className="min-w-0 flex-1 truncate text-lg font-semibold text-neutral-900">{person.name}</h2>
					<button type="button" onClick={onClose} aria-label="Close" className="rounded-full p-1.5 text-neutral-600 hover:bg-neutral-100"><X aria-hidden="true" className="h-4 w-4" /></button>
				</div>
				{person.emails.map((e) => <a key={e} href={`mailto:${e}`} className={row + " hover:text-blue-700"}><Mail aria-hidden="true" className="mt-0.5 h-4 w-4 shrink-0 text-neutral-500" /><span className="break-all">{e}</span></a>)}
				{person.phones.map((p) => <a key={p} href={`tel:${p}`} className={row + " hover:text-blue-700"}><Phone aria-hidden="true" className="mt-0.5 h-4 w-4 shrink-0 text-neutral-500" /><span>{p}</span></a>)}
				{person.addresses.map((a) => (
					<a key={a.address} href={`https://www.openstreetmap.org/search?query=${encodeURIComponent(a.address)}`} target="_blank" rel="noopener noreferrer" className={row + " hover:text-blue-700"}>
						<MapPin aria-hidden="true" className="mt-0.5 h-4 w-4 shrink-0 text-neutral-500" /><span><span className="block text-xs text-neutral-500">{a.label}</span>{a.address}</span>
					</a>
				))}
				{person.birthday && <div className={row}><Cake aria-hidden="true" className="mt-0.5 h-4 w-4 shrink-0 text-neutral-500" /><span>Birthday: {monthName(person.birthday.month)} {person.birthday.day}{person.birthday.year ? `, ${person.birthday.year}` : ""}</span></div>}
				{person.anniversary && <div className={row}><Cake aria-hidden="true" className="mt-0.5 h-4 w-4 shrink-0 text-neutral-500" /><span>Anniversary: {monthName(person.anniversary.month)} {person.anniversary.day}{person.anniversary.year ? `, ${person.anniversary.year}` : ""}</span></div>}
				<a href={`/contacts?q=${encodeURIComponent(person.emails[0] ?? person.name)}`} className="mt-3 inline-flex text-sm font-medium text-blue-700 hover:underline">Open in Contacts</a>
			</div>
		</div>
	);
}
