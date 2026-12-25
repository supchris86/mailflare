"use client";

// Post: Mailflare's launcher (/launch) as Post's home page, laid out like Google's: Post's icon and a big four-color
// "Post" (dressed up on holidays), one search box for mail, people, events and Drive with "Ask" for Mailflare's
// assistant, quick-create buttons, questions for the assistant, and today at a glance. Post for Windows has the same
// home page (windows/frontend/components/home). Replaces the Launcher plugin's page (patch-launcher.mjs).

import { lazy, Suspense, useEffect, useMemo, useState, useSyncExternalStore, type CSSProperties, type ReactNode } from "react";
import Link from "next/link";
import { useAssistantAvailability } from "@mailflare/plugin-sdk/host/app/(dashboard)/use-assistant-availability";
import { useLanguage } from "@mailflare/plugin-sdk/host/components/language-provider";
import { authFetch } from "@mailflare/plugin-sdk/host/lib/auth/client";
import { usePageLoading } from "@mailflare/plugin-sdk/host/components/page-loading";
import { useBranding } from "@mailflare/plugin-sdk/host/components/branding-provider";
import { useCompose } from "@mailflare/plugin-sdk/host/components/compose/compose-context";
import { AppIcon } from "@mailflare/plugin-sdk/host/design-system";
import { useVisibleApps } from "@mailflare/plugin-sdk/host/plugins/use-visible-apps";

const AgentPanel = lazy(() => import("@mailflare/plugin-sdk/host/components/agent/agent-panel").then((module) => ({ default: module.AgentPanel })));
const noChanges = () => () => undefined;

type Holiday = "christmas" | "newyear" | "valentine" | "stpatrick" | "july4" | "halloween" | "thanksgiving" | null;
const COLORS: Record<string, string[]> = {
	none: ["#4285F4", "#EA4335", "#FBBC05", "#34A853"],
	christmas: ["#1E8E3E", "#D93025", "#1E8E3E", "#D93025"],
	newyear: ["#B8860B", "#4285F4", "#B8860B", "#9334E6"],
	valentine: ["#D93025", "#E91E63", "#D93025", "#E91E63"],
	stpatrick: ["#1E8E3E", "#34A853", "#0B8043", "#34A853"],
	july4: ["#D93025", "#4285F4", "#D93025", "#1A47B8"],
	halloween: ["#F57C00", "#7B1FA2", "#F57C00", "#2E7D32"],
	thanksgiving: ["#B45309", "#D97706", "#92400E", "#CA8A04"],
};
const HOLIDAY_NAMES: Record<string, string> = { christmas: "Merry Christmas", newyear: "Happy New Year", valentine: "Happy Valentine's Day", stpatrick: "Happy St. Patrick's Day", july4: "Happy Fourth of July", halloween: "Happy Halloween", thanksgiving: "Happy Thanksgiving" };
function holidayOf(d = new Date()): Holiday {
	const m = d.getMonth() + 1, day = d.getDate();
	if (m === 12 && day <= 26) return "christmas";
	if ((m === 12 && day === 31) || (m === 1 && day <= 2)) return "newyear";
	if (m === 2 && day >= 12 && day <= 14) return "valentine";
	if (m === 3 && day === 17) return "stpatrick";
	if (m === 7 && day >= 3 && day <= 4) return "july4";
	if (m === 10 && day >= 24) return "halloween";
	if (m === 11) {
		const first = new Date(d.getFullYear(), 10, 1).getDay();
		const t = 1 + ((4 - first + 7) % 7) + 21;
		if (day >= t - 2 && day <= t) return "thanksgiving";
	}
	return null;
}

const abs = (s: CSSProperties): CSSProperties => ({ position: "absolute", pointerEvents: "none", ...s });
function Decor({ holiday, letter }: { holiday: Holiday; letter: number }) {
	if (letter !== 1) return null;
	if (holiday === "christmas") return (
		<svg viewBox="0 0 120 100" style={abs({ top: "-0.42em", left: "50%", width: "0.75em", height: "0.62em", transform: "translateX(-50%)", filter: "drop-shadow(0 1px 1px rgba(0,0,0,.25))" })} aria-hidden>
			<path d="M60 42 C38 8 8 10 10 34 C12 52 40 52 60 44Z" fill="#D93025" /><path d="M60 42 C82 8 112 10 110 34 C108 52 80 52 60 44Z" fill="#D93025" />
			<path d="M60 44 L42 96 L52 90 L58 98 L62 46Z" fill="#B3261E" /><path d="M60 44 L78 96 L68 90 L62 98 L58 46Z" fill="#C5221F" />
			<ellipse cx="60" cy="43" rx="11" ry="9" fill="#EA4335" />
		</svg>
	);
	if (holiday === "halloween") return (
		<svg viewBox="0 0 100 90" style={abs({ top: "0.18em", left: "50%", width: "0.7em", height: "0.62em", transform: "translateX(-50%)" })} aria-hidden>
			<path d="M50 14 C54 4 60 2 64 4 C58 6 56 10 55 16Z" fill="#2E7D32" />
			<ellipse cx="30" cy="54" rx="22" ry="30" fill="#EF6C00" /><ellipse cx="70" cy="54" rx="22" ry="30" fill="#EF6C00" /><ellipse cx="50" cy="54" rx="22" ry="32" fill="#FB8C00" />
			<path d="M36 46 L44 40 L44 50Z M64 46 L56 40 L56 50Z" fill="#3E2723" /><path d="M34 62 Q50 76 66 62 L60 64 L56 60 L50 66 L44 60 L40 64Z" fill="#3E2723" />
		</svg>
	);
	if (holiday === "valentine") return <svg viewBox="0 0 24 22" style={abs({ top: "0.32em", left: "50%", width: "0.32em", height: "0.3em", transform: "translateX(-50%)" })} aria-hidden><path d="M12 21 C-6 9 4 -4 12 5 C20 -4 30 9 12 21Z" fill="#fff" /></svg>;
	if (holiday === "stpatrick") return (
		<svg viewBox="0 0 40 44" style={abs({ top: "0.25em", left: "50%", width: "0.34em", height: "0.38em", transform: "translateX(-50%)" })} aria-hidden>
			<circle cx="20" cy="11" r="9" fill="#34A853" /><circle cx="10" cy="21" r="9" fill="#1E8E3E" /><circle cx="30" cy="21" r="9" fill="#1E8E3E" />
		</svg>
	);
	return null;
}

function PostLogo({ holiday }: { holiday: Holiday }) {
	const branding = useBranding();
	const colors = COLORS[holiday ?? "none"];
	return (
		<div className="flex select-none flex-col items-center" title={holiday ? HOLIDAY_NAMES[holiday] : "Post"}>
			<img src={branding.iconUrl || "/icon-96.png"} alt="" style={{ width: 80, height: 80, filter: "drop-shadow(0 4px 8px rgba(0,0,0,.25))" }} />
			<div aria-label="Post" style={{ position: "relative", marginTop: 8, fontSize: "clamp(64px, 11vw, 104px)", fontWeight: 600, lineHeight: 1, letterSpacing: "-0.04em", fontFamily: "'Google Sans', 'Product Sans', ui-sans-serif, system-ui, sans-serif" }}>
				{"Post".split("").map((ch, i) => (
					<span key={i} style={{ position: "relative", display: "inline-block", color: colors[i] }}>{ch}<Decor holiday={holiday} letter={i} /></span>
				))}
			</div>
			{holiday && <div className="mt-3 text-sm text-fg-muted">{HOLIDAY_NAMES[holiday]}</div>}
		</div>
	);
}

type Msg = { id: string; subject: string | null; fromAddr: string; read: boolean; status: string; createdAt: string | number };
type Person = { id: string; name: string; emails: string[] };
type Ev = { id: string; title: string; location?: string; startsAt: string; endsAt: string; allDay?: boolean };
type DriveItem = { id: string; name: string; kind: string; parentId: string | null };

const PROMPTS = ["Summarize my unread mail", "What's on my calendar this week?", "Which emails are waiting on my reply?"];
const fromName = (addr: string) => (addr.match(/^\s*"?([^"<]+?)"?\s*</)?.[1] ?? addr).trim();
function whenText(d: Date, allDay = false) {
	const now = new Date(), tomorrow = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1);
	const day = d.toDateString() === now.toDateString() ? "Today" : d.toDateString() === tomorrow.toDateString() ? "Tomorrow" : d.toLocaleDateString([], { weekday: "short", month: "short", day: "numeric" });
	return allDay ? day : `${day}, ${d.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}`;
}
async function json<T>(path: string, init?: RequestInit): Promise<T | null> {
	try {
		const r = await authFetch(path, init);
		return r.ok ? ((await r.json()) as T) : null;
	} catch { return null; }
}

function Icon({ d, color }: { d: string; color?: string }) {
	return <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke={color ?? "currentColor"} strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden><path d={d} /></svg>;
}
const I = {
	mail: "M4 5h16a1 1 0 0 1 1 1v12a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1zm-1 1 9 7 9-7",
	cal: "M7 3v3m10-3v3M4 8h16M5 5h14a1 1 0 0 1 1 1v13a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1z",
	note: "M14 3H6a1 1 0 0 0-1 1v16a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1V8zM14 3v5h5M9 13h6M9 17h4",
	video: "M15 10l5-3v10l-5-3M4 6h11v12H4z",
	spark: "M12 3l1.8 5.2L19 10l-5.2 1.8L12 17l-1.8-5.2L5 10l5.2-1.8zM19 15l.9 2.1L22 18l-2.1.9L19 21l-.9-2.1L16 18l2.1-.9z",
	search: "M11 4a7 7 0 1 1 0 14 7 7 0 0 1 0-14zm10 17-5-5",
	user: "M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8zm-7 9a7 7 0 0 1 14 0",
	file: "M14 3H6a1 1 0 0 0-1 1v16a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1V8zM14 3v5h5",
	alarm: "M12 21a8 8 0 1 0 0-16 8 8 0 0 0 0 16zm0-12v4l2 2M5 3 2 6m17-3 3 3",
	x: "M6 6l12 12M18 6 6 18",
	plus: "M12 5v14M5 12h14",
};

function Chip({ icon, color, onClick, href, children }: { icon: string; color?: string; onClick?: () => void; href?: string; children: ReactNode }) {
	const cls = "flex items-center gap-2 rounded-full bg-surface-muted px-4 py-2.5 text-sm text-fg transition-colors hover:bg-surface-strong";
	return href ? <Link href={href} className={cls}><Icon d={icon} color={color} />{children}</Link> : <button type="button" onClick={onClick} className={cls}><Icon d={icon} color={color} />{children}</button>;
}

export default function PostHomePage() {
	const { t } = useLanguage();
	const apps = useVisibleApps();
	usePageLoading(!apps);
	const compose = useCompose();
	const assistant = useAssistantAvailability() === true;
	const headerSlot = useSyncExternalStore(noChanges, () => document.getElementById("launcher-header-slot"), () => null);
	const holiday = useMemo(() => holidayOf(), []);
	const has = (href: string) => !!apps?.some((a) => a.href === href);

	const [q, setQ] = useState("");
	const [focused, setFocused] = useState(false);
	const [chat, setChat] = useState(false);
	const [prompt, setPrompt] = useState<{ text: string } | undefined>(undefined);
	const [mail, setMail] = useState<Msg[]>([]);
	const [people, setPeople] = useState<Person[]>([]);
	const [events, setEvents] = useState<Ev[]>([]);
	const [files, setFiles] = useState<DriveItem[]>([]);
	const [searching, setSearching] = useState(false);
	const [unread, setUnread] = useState<number | null>(null);
	const [nextEvent, setNextEvent] = useState<Ev | null>(null);
	const [nextAlarm, setNextAlarm] = useState<number | null>(null);
	const [allPeople, setAllPeople] = useState<Person[] | null>(null);
	const [yearEvents, setYearEvents] = useState<Ev[] | null>(null);

	// Today at a glance.
	useEffect(() => {
		void json<{ badges: Record<string, number> }>("/api/apps/badges").then((b) => {
			const n = Object.entries(b?.badges ?? {}).find(([k]) => k.includes("email") || k.includes("mail"))?.[1];
			setUnread(typeof n === "number" ? n : null);
		});
		const now = new Date();
		void json<{ events: Ev[] }>(`/api/calendar/events?start=${encodeURIComponent(now.toISOString())}&end=${encodeURIComponent(new Date(now.getTime() + 7 * 86400000).toISOString())}`).then((r) => {
			const up = (r?.events ?? []).filter((e) => new Date(e.endsAt) > now).sort((a, b) => +new Date(a.startsAt) - +new Date(b.startsAt));
			setNextEvent(up.find((e) => !e.allDay) ?? up[0] ?? null);
		});
		void json<{ state?: { alarms?: { h: number; m: number; repeat: number[]; enabled: boolean; snoozeUntil?: number | null }[] } }>("/clock/api/state").then((r) => {
			let best = Infinity;
			for (const a of r?.state?.alarms ?? []) {
				if (!a.enabled) continue;
				if (a.snoozeUntil) { best = Math.min(best, a.snoozeUntil); continue; }
				for (let k = 0; k < 8; k++) {
					const c = new Date(now.getFullYear(), now.getMonth(), now.getDate() + k, a.h, a.m);
					if (c > now && (!a.repeat?.length || a.repeat.includes(c.getDay()))) { best = Math.min(best, c.getTime()); break; }
				}
			}
			setNextAlarm(best === Infinity ? null : best);
		});
	}, []);

	// Search mail, people, events and Drive.
	useEffect(() => {
		const term = q.trim();
		if (term.length < 2 || chat) { setMail([]); setPeople([]); setEvents([]); setFiles([]); return; }
		const lower = term.toLowerCase();
		const t = setTimeout(async () => {
			setSearching(true);
			const ppl = allPeople ?? (await json<{ people: Person[] }>("/api/post/people"))?.people ?? [];
			if (!allPeople) setAllPeople(ppl);
			let evs = yearEvents;
			if (!evs) {
				const now = Date.now();
				evs = (await json<{ events: Ev[] }>(`/api/calendar/events?start=${encodeURIComponent(new Date(now - 30 * 86400000).toISOString())}&end=${encodeURIComponent(new Date(now + 365 * 86400000).toISOString())}`))?.events ?? [];
				setYearEvents(evs);
			}
			const [m, d] = await Promise.all([
				json<{ messages: Msg[] }>(`/api/messages?q=${encodeURIComponent(term)}&limit=6`),
				has("/drive") ? json<{ items: DriveItem[] }>(`/api/drive/items?q=${encodeURIComponent(term)}`) : Promise.resolve(null),
			]);
			setMail((m?.messages ?? []).slice(0, 6));
			setPeople(ppl.filter((p) => `${p.name} ${p.emails.join(" ")}`.toLowerCase().includes(lower)).slice(0, 4));
			const now = Date.now();
			setEvents(evs.filter((e) => `${e.title} ${e.location ?? ""}`.toLowerCase().includes(lower)).sort((a, b) => Math.abs(+new Date(a.startsAt) - now) - Math.abs(+new Date(b.startsAt) - now)).slice(0, 4));
			setFiles((d?.items ?? []).slice(0, 4));
			setSearching(false);
		}, 220);
		return () => clearTimeout(t);
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [q, chat]);
	const any = mail.length + people.length + events.length + files.length > 0;
	const showResults = focused && q.trim().length >= 2 && !chat && (any || searching);

	function ask(text: string) {
		if (!assistant) return;
		setPrompt({ text: text.trim() });
		setChat(true);
		setQ("");
	}
	async function startCall() {
		const r = await json<{ joinUrl: string }>("/api/calls/meetings", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ video: true }) });
		if (r?.joinUrl) window.location.href = r.joinUrl;
	}

	return (
		<div className="relative flex h-full flex-col">
			<div className={`flex min-h-0 flex-1 flex-col overflow-y-auto transition duration-300 motion-reduce:transition-none ${chat ? "pointer-events-none -translate-y-12 opacity-0" : ""}`} inert={chat}>
				<div className="mx-auto flex w-full max-w-[720px] flex-col items-center px-4 pt-[7vh] pb-10">
					<h1 className="sr-only">Post</h1>
					<PostLogo holiday={holiday} />

					<div className="relative mt-8 w-full">
						<div className={`flex h-14 items-center gap-1 border border-line bg-surface px-2 shadow-sm ${showResults ? "rounded-t-[28px] border-b-transparent" : "rounded-full"} ${focused ? "shadow-md" : ""}`}>
							<button type="button" aria-label="New email" title="New email" onClick={() => compose.openComposer()} className="rounded-full p-2.5 text-fg-muted hover:bg-surface-muted"><Icon d={I.plus} /></button>
							<input value={q} onChange={(e) => setQ(e.target.value)} onFocus={() => setFocused(true)} onBlur={() => setTimeout(() => setFocused(false), 150)}
								onKeyDown={(e) => { if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) { e.preventDefault(); ask(q); } else if (e.key === "Escape") setQ(""); }}
								placeholder="Search mail, people, events and files" aria-label="Search Post"
								className="h-full min-w-0 flex-1 border-0 bg-transparent px-2 text-base text-fg shadow-none outline-none focus:ring-0" />
							{q && <button type="button" aria-label="Clear" onClick={() => setQ("")} className="rounded-full p-2 text-fg-muted hover:text-fg"><Icon d={I.x} /></button>}
							{assistant && (
								<button type="button" onClick={() => ask(q)} title="Ask Mailflare's assistant (Ctrl+Enter)" className="flex items-center gap-1.5 rounded-full bg-surface-muted px-4 py-2 text-sm font-medium text-fg hover:bg-surface-strong">
									<Icon d={I.spark} color="#9334E6" />Ask
								</button>
							)}
						</div>
						{showResults && (
							<div className="absolute inset-x-0 top-14 z-20 max-h-[60vh] overflow-y-auto rounded-b-[28px] border border-t-0 border-line bg-surface pb-3 shadow-md">
								<div className="mx-4 border-t border-line" />
								{searching && !any && <div className="px-5 py-3 text-sm text-fg-muted">Searching…</div>}
								<Group title="Mail" show={mail.length > 0}>
									{mail.map((m) => <Row key={m.id} icon={I.mail} href={`/${m.status === "sent" ? "sent" : "inbox"}/${m.id}`} title={m.subject || "(no subject)"} sub={`${fromName(m.fromAddr)} · ${new Date(m.createdAt).toLocaleDateString([], { month: "short", day: "numeric" })}`} bold={!m.read} />)}
								</Group>
								<Group title="People" show={people.length > 0}>
									{people.map((p) => <Row key={p.id} icon={I.user} title={p.name || p.emails[0]} sub={p.emails[0] ? "Write an email" : ""} onClick={() => p.emails[0] && compose.openComposer({ to: [p.emails[0]] })} />)}
								</Group>
								<Group title="Events" show={events.length > 0}>
									{events.map((e) => <Row key={e.id + e.startsAt} icon={I.cal} href="/calendar" title={e.title || "(no title)"} sub={whenText(new Date(e.startsAt), e.allDay) + (e.location ? ` · ${e.location}` : "")} />)}
								</Group>
								<Group title="Drive" show={files.length > 0}>
									{files.map((f) => <Row key={f.id} icon={I.file} href={f.kind === "folder" ? `/drive?folder=${encodeURIComponent(f.id)}` : `/api/drive/items/${encodeURIComponent(f.id)}/content`} title={f.name} sub={f.kind === "folder" ? "Folder" : "Open"} />)}
								</Group>
								{assistant && (
									<div className="mt-2 px-5">
										<button type="button" onMouseDown={(e) => e.preventDefault()} onClick={() => ask(q)} className="flex items-center gap-1.5 rounded-full border border-line px-3 py-1.5 text-xs text-fg hover:bg-surface-muted"><Icon d={I.spark} color="#9334E6" />Ask about “{q.trim()}”</button>
									</div>
								)}
							</div>
						)}
					</div>

					<div className="mt-7 flex flex-wrap justify-center gap-2.5">
						<Chip icon={I.mail} onClick={() => compose.openComposer()}>New email</Chip>
						{has("/calendar") && <Chip icon={I.cal} href="/calendar">New event</Chip>}
						{has("/tasks-notes") && <Chip icon={I.note} href="/tasks-notes">New note</Chip>}
						{has("/calls") && <Chip icon={I.video} onClick={() => void startCall()}>Start a call</Chip>}
					</div>
					{assistant && (
						<div className="mt-3 flex flex-wrap justify-center gap-2.5">
							{PROMPTS.map((p) => <Chip key={p} icon={I.spark} color="#9334E6" onClick={() => ask(p)}>{p}</Chip>)}
						</div>
					)}

					<div className="mt-10 grid w-full grid-cols-1 gap-3 sm:grid-cols-3">
						<Glance icon={I.mail} color="#4285F4" label="Unread" value={unread === null ? "Inbox" : unread ? `${unread > 999 ? "999+" : unread} unread` : "All caught up"} href="/inbox" />
						{has("/calendar") && <Glance icon={I.cal} color="#34A853" label="Next event" value={nextEvent ? nextEvent.title || "(no title)" : "Nothing this week"} sub={nextEvent ? whenText(new Date(nextEvent.startsAt), nextEvent.allDay) : undefined} href="/calendar" />}
						{has("/clock") && <Glance icon={I.alarm} color="#F57C00" label="Next alarm" value={nextAlarm ? new Date(nextAlarm).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" }) : "No alarms set"} sub={nextAlarm ? whenText(new Date(nextAlarm), true) : undefined} href="/clock" />}
					</div>

					<ul className="mt-10 grid w-full grid-cols-4 gap-2 sm:grid-cols-6">
						{apps?.filter((a) => a.menu).map((a) => (
							<li key={a.id}>
								<Link href={a.href} className="group flex flex-col items-center gap-1 rounded-2xl p-2 text-center text-xs text-fg-body">
									<span className="transition-transform duration-200 group-hover:scale-110"><AppIcon src={a.icon} /></span>
									<span className="truncate">{t(a.labelKey as Parameters<typeof t>[0])}</span>
								</Link>
							</li>
						))}
					</ul>
				</div>
			</div>
			{assistant && chat && (
				<div className="absolute inset-0">
					<div className="h-full w-full" onKeyDown={(e) => { if (e.key === "Escape" && !(e.target as HTMLElement).closest("[role=dialog]")) setChat(false); }}>
						<Suspense fallback={null}>
							<AgentPanel open variant="page" collapsed={false} headerSlot={headerSlot} fullSize={false} draftPrompt={prompt} onClose={() => setChat(false)} />
						</Suspense>
					</div>
				</div>
			)}
		</div>
	);
}

function Group({ title, show, children }: { title: string; show: boolean; children: ReactNode }) {
	if (!show) return null;
	return <div className="pt-2"><div className="px-5 py-1 text-[11px] font-medium uppercase tracking-wide text-fg-muted">{title}</div>{children}</div>;
}
function Row({ icon, title, sub, href, onClick, bold }: { icon: string; title: string; sub?: string; href?: string; onClick?: () => void; bold?: boolean }) {
	const inner = (
		<>
			<span className="shrink-0 text-fg-muted"><Icon d={icon} /></span>
			<span className="min-w-0 flex-1">
				<span className={`block truncate text-sm text-fg ${bold ? "font-semibold" : ""}`}>{title}</span>
				{sub && <span className="block truncate text-xs text-fg-muted">{sub}</span>}
			</span>
		</>
	);
	const cls = "flex w-full items-center gap-3 px-5 py-2 text-left hover:bg-surface-muted";
	return href ? <Link href={href} className={cls} onMouseDown={(e) => e.preventDefault()}>{inner}</Link> : <button type="button" className={cls} onMouseDown={(e) => e.preventDefault()} onClick={onClick}>{inner}</button>;
}
function Glance({ icon, color, label, value, sub, href }: { icon: string; color: string; label: string; value: string; sub?: string; href: string }) {
	return (
		<Link href={href} className="flex items-center gap-3 rounded-2xl border border-line bg-surface p-4 text-left transition-shadow hover:shadow-md">
			<span className="flex size-10 shrink-0 items-center justify-center rounded-full" style={{ background: `${color}1f` }}><Icon d={icon} color={color} /></span>
			<span className="min-w-0 flex-1">
				<span className="block text-xs text-fg-muted">{label}</span>
				<span className="block truncate text-sm font-medium text-fg">{value}</span>
				{sub && <span className="block truncate text-xs text-fg-muted">{sub}</span>}
			</span>
		</Link>
	);
}
