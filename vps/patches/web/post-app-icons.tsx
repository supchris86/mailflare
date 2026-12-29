// Post: the web app's apps menu draws the same icons as Post for Windows' apps grid: Post's own picture icons for
// Mail, Contacts, Calendar, Tasks & Notes, Calls, Clock, Drive, Packages, Messages and Booking (public/post-icons), and Settings. Apps it doesn't know keep the picture they registered.
// Copied to src/components/post-app-icons.tsx by patch-apps-menu.mjs.
import { AppIcon } from "@/design-system";

type Art = { color: string; svg: string; picture?: string };

const ART: Record<string, Art> = {
	mail: { picture: "/post-icons/mail.png", color: "#4285F4", svg: '<path d="m22 7-8.991 5.727a2 2 0 0 1-2.009 0L2 7"/><rect x="2" y="4" width="20" height="16" rx="2"/>' },
	calendar: { picture: "/post-icons/calendar.png", color: "#34A853", svg: '<path d="M8 2v3"/><path d="M16 2v3"/><rect x="3" y="3" width="18" height="18" rx="2"/><path d="M3 9h18"/><path d="M8 13h.01"/><path d="M12 13h.01"/><path d="M16 13h.01"/><path d="M8 17h.01"/><path d="M12 17h.01"/><path d="M16 17h.01"/>' },
	contacts: { picture: "/post-icons/contacts.png", color: "#EA4335", svg: '<circle cx="12" cy="8" r="5"/><path d="M20 21a8 8 0 0 0-16 0"/>' },
	drive: { picture: "/post-icons/drive.png", color: "#FBBC05", svg: '<path d="M10 16h.01"/><path d="M2.212 11.577a2 2 0 0 0-.212.896V18a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-5.527a2 2 0 0 0-.212-.896L18.55 5.11A2 2 0 0 0 16.76 4H7.24a2 2 0 0 0-1.79 1.11z"/><path d="M21.946 12.013H2.054"/><path d="M6 16h.01"/>' },
	tasks: { picture: "/post-icons/notes.png", color: "#9334E6", svg: '<path d="M13.4 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-7.4"/><path d="M2 6h4"/><path d="M2 10h4"/><path d="M2 14h4"/><path d="M2 18h4"/><path d="M21.378 5.626a1 1 0 1 0-3.004-3.004l-5.01 5.012a2 2 0 0 0-.506.854l-.837 2.87a.5.5 0 0 0 .62.62l2.87-.837a2 2 0 0 0 .854-.506z"/>' },
	clock: { picture: "/post-icons/clock.png", color: "#F57C00", svg: '<circle cx="12" cy="13" r="8"/><path d="M12 9v4l2 2"/><path d="M5 3 2 6"/><path d="m22 6-3-3"/><path d="M6.38 18.7 4 21"/><path d="M17.64 18.67 20 21"/>' },
	calls: { picture: "/post-icons/calls.png", color: "#0B8043", svg: '<path d="m16 13 5.223 3.482a.5.5 0 0 0 .777-.416V7.87a.5.5 0 0 0-.752-.432L16 10.5"/><rect x="2" y="6" width="14" height="12" rx="2"/>' },
	booking: { picture: "/post-icons/booking.png", color: "#1A73E8", svg: '<path d="M8 2v3"/><path d="M16 2v3"/><rect x="3" y="3" width="18" height="18" rx="2"/><path d="M3 9h18"/><path d="m9 15 2 2 4-4"/>' },
	messages: { picture: "/post-icons/messages.png", color: "#1A73E8", svg: '<path d="M7.9 20A9 9 0 1 0 4 16.1L2 22Z"/>' },
	packages: { picture: "/post-icons/packages.png", color: "#8D6E63", svg: '<path d="M11 21.73a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16V8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73z"/><path d="M12 22V12"/><polyline points="3.29 7 12 12 20.71 7"/><path d="m7.5 4.27 9 5.15"/>' },
	settings: { picture: "/post-icons/settings.png", color: "#5F6368", svg: '<path d="M9.671 4.136a2.34 2.34 0 0 1 4.659 0 2.34 2.34 0 0 0 3.319 1.915 2.34 2.34 0 0 1 2.33 4.033 2.34 2.34 0 0 0 0 3.831 2.34 2.34 0 0 1-2.33 4.033 2.34 2.34 0 0 0-3.319 1.915 2.34 2.34 0 0 1-4.659 0 2.34 2.34 0 0 0-3.32-1.915 2.34 2.34 0 0 1-2.33-4.033 2.34 2.34 0 0 0 0-3.831A2.34 2.34 0 0 1 6.35 6.051a2.34 2.34 0 0 0 3.319-1.915"/><circle cx="12" cy="12" r="3"/>' },
};

/** Which of Post's apps an entry is, from its link and name (booking before calendar: bookings live under it). */
function which(href: string, label: string): Art | null {
	const s = `${href} ${label}`.toLowerCase();
	if (/book/.test(s)) return ART.booking;
	if (/task|note/.test(s)) return ART.tasks;
	if (/package|parcel/.test(s)) return ART.packages;
	if (/messages|sms/.test(s)) return ART.messages;
	if (/clock|alarm/.test(s)) return ART.clock;
	if (/calendar/.test(s)) return ART.calendar;
	if (/contact|people/.test(s)) return ART.contacts;
	if (/drive|files/.test(s)) return ART.drive;
	if (/call|meet|video/.test(s)) return ART.calls;
	if (/setting/.test(s)) return ART.settings;
	if (/mail|inbox/.test(s) || href === "/") return ART.mail;
	return null;
}

export function PostAppIcon({ href, labelKey, src }: { href: string; labelKey: string; src: string }) {
	const art = which(href, labelKey);
	if (!art) return <AppIcon src={src} className="size-12" />;
	if (art.picture) {
		// eslint-disable-next-line @next/next/no-img-element
		return <img src={art.picture} alt="" aria-hidden="true" className="mb-1.5 size-11 object-contain" draggable={false} />;
	}
	return (
		<span
			className="mb-1.5 flex size-11 items-center justify-center rounded-full"
			style={{ background: `${art.color}1f`, color: art.color }}
			aria-hidden="true"
		>
			<svg
				viewBox="0 0 24 24"
				width={20}
				height={20}
				fill="none"
				stroke="currentColor"
				strokeWidth={2}
				strokeLinecap="round"
				strokeLinejoin="round"
				dangerouslySetInnerHTML={{ __html: art.svg }}
			/>
		</span>
	);
}
