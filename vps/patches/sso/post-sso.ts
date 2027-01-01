// Post: "Sign in with Mailflare" for Post's apps (Windows, Android). Patched into our server image
// (.github/workflows/server-image.yml copies vps/patches/sso/ into the upstream source).
//
// An app opens /api/auth/sso/approve in the browser with PKCE (RFC 7636). The person, already signed in to
// Mailflare there (or signing in on that page), taps Continue; the page asks /api/auth/sso/grant for a one-time
// code and sends it back to the app's own address. The app trades the code and its secret verifier at
// /api/auth/sso/token for a JMAP device key (listed under Settings → Devices, revocable) and a session of its
// own (for Drive and the plugins). The code is a 5-minute, single-use login challenge, signed together with
// the app, its address and the PKCE challenge, so it is worthless to anyone without the verifier.

const enc = new TextEncoder();

export interface SsoClient {
	name: string;
	redirect: (uri: string) => boolean;
	/** What the app gets besides a session: a JMAP device key (mail), a CalDAV/CardDAV-only app password, or nothing more. */
	grants?: "device" | "dav" | "session";
}

const scheme = (prefix: string) => (uri: string) => uri === `${prefix}:/sso` || uri.startsWith(`${prefix}:/sso?`);
const loopback = (uri: string) => {
	try {
		const u = new URL(uri);
		return u.protocol === "http:" && (u.hostname === "127.0.0.1" || u.hostname === "localhost" || u.hostname === "[::1]") && u.pathname === "/sso";
	} catch {
		return false;
	}
};

/** The apps that may ask, and where each may be sent back to. */
export const SSO_CLIENTS: Record<string, SsoClient> = {
	"post-windows": { name: "Post for Windows", redirect: loopback },
	// Post for Windows' calendar (CalDAV): asked with the app's own session, never through the browser.
	"post-windows-dav": { name: "Post for Windows calendar", redirect: loopback, grants: "dav" },
	"post-android": { name: "Post for Android", redirect: scheme("com.post.email") },
	"post-calendar": { name: "Post Calendar", redirect: scheme("com.post.calendar"), grants: "dav" },
	"post-contacts": { name: "Post Contacts", redirect: scheme("com.post.contacts"), grants: "dav" },
	// Tasks & Notes, its own app since it left Post Calendar: reminders over CalDAV and notes in Mailflare Drive.
	"post-tasks": { name: "Tasks & Notes", redirect: scheme("com.post.tasks"), grants: "dav" },
	"post-drive": { name: "Post Drive", redirect: scheme("com.post.drive"), grants: "session" },
	// Porch, the packages app (Package Tracking left Post for it): a device key, like the Porch watchapp's.
	"post-porch": { name: "Porch", redirect: scheme("com.post.porch"), grants: "device" },
};

export function ssoClient(clientId: string, redirectUri: string): SsoClient | null {
	const c = SSO_CLIENTS[clientId];
	return c && c.redirect(redirectUri) ? c : null;
}

export function b64url(bytes: ArrayBuffer | Uint8Array): string {
	const b = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
	let s = "";
	for (const x of b) s += String.fromCharCode(x);
	return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function fromB64url(s: string): string {
	return atob(s.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((s.length + 3) % 4));
}

export async function sha256b64url(text: string): Promise<string> {
	return b64url(await crypto.subtle.digest("SHA-256", enc.encode(text)));
}

// Codes live five minutes, so a key made when the server starts is enough (a restart only voids codes in flight).
let hmacKey: Promise<CryptoKey> | null = null;
function key(): Promise<CryptoKey> {
	hmacKey ??= crypto.subtle.importKey("raw", crypto.getRandomValues(new Uint8Array(32)), { name: "HMAC", hash: "SHA-256" }, false, ["sign", "verify"]);
	return hmacKey;
}

export async function seal(payload: Record<string, string>): Promise<string> {
	const body = b64url(enc.encode(JSON.stringify(payload)));
	const sig = b64url(await crypto.subtle.sign("HMAC", await key(), enc.encode(body)));
	return `${body}.${sig}`;
}

export async function unseal(token: string): Promise<Record<string, string> | null> {
	const [body, sig] = token.split(".");
	if (!body || !sig) return null;
	const raw = Uint8Array.from(fromB64url(sig), (c) => c.charCodeAt(0));
	if (!(await crypto.subtle.verify("HMAC", await key(), raw, enc.encode(body)))) return null;
	try {
		return JSON.parse(new TextDecoder().decode(Uint8Array.from(fromB64url(body), (c) => c.charCodeAt(0))));
	} catch {
		return null;
	}
}

export function cleanDeviceName(name: unknown, fallback: string): string {
	const s = typeof name === "string" ? name.replace(/[\u0000-\u001f]/g, "").trim() : "";
	return (s || fallback).slice(0, 100);
}
