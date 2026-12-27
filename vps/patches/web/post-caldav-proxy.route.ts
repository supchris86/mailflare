// Post: a CalDAV relay for Tasks & Notes in the browser and in Post for Windows (see vps/patches/web/patch-tasks-dav.mjs).
// A web page can't send PROPFIND or REPORT to another server (CORS), so Tasks & Notes asks Mailflare to make the request
// for the signed-in user: POST /api/post-tasks/caldav with the method, address, body and credentials; the answer comes back
// as status, ETag and body. Only https to public addresses (no redirects, no private networks), only CalDAV's methods,
// bounded in size and time. Nothing is stored: the credentials stay on the device that sends them.
import { lookup } from "node:dns/promises";
import { isIP } from "node:net";
import { NextResponse } from "next/server";
import { requireSessionUser } from "@/lib/api/auth";
import { hasValidSessionMutationOrigin } from "@/lib/auth/origin";
import { getEnv } from "@/lib/cloudflare";

const METHODS = new Set(["PROPFIND", "REPORT", "GET", "PUT", "DELETE", "MKCALENDAR", "PROPPATCH", "OPTIONS"]);
const MAX_BODY = 2 * 1024 * 1024;
const MAX_ANSWER = 8 * 1024 * 1024;
const NO_STORE = { "Cache-Control": "no-store" };

function privateAddress(ip: string): boolean {
	if (isIP(ip) === 4) {
		const [a, b] = ip.split(".").map(Number);
		return a === 10 || a === 127 || a === 0 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127) || a >= 224;
	}
	const v = ip.toLowerCase();
	if (v.startsWith("::ffff:")) return privateAddress(v.slice(7));
	return v === "::1" || v === "::" || v.startsWith("fc") || v.startsWith("fd") || v.startsWith("fe8") || v.startsWith("fe9") || v.startsWith("fea") || v.startsWith("feb") || v.startsWith("ff");
}

export async function POST(request: Request) {
	const env = getEnv();
	const auth = await requireSessionUser(env, request);
	if (auth.error) return auth.error;
	if (!hasValidSessionMutationOrigin(request)) return NextResponse.json({ error: "Invalid origin" }, { status: 403 });
	const raw = await request.text().catch(() => "");
	if (raw.length > MAX_BODY + 64 * 1024) return NextResponse.json({ error: "Too large" }, { status: 413, headers: NO_STORE });
	let input: { url?: string; method?: string; depth?: string; body?: string; contentType?: string; username?: string; password?: string; ifMatch?: string; ifNoneMatch?: string };
	try { input = JSON.parse(raw); } catch { return NextResponse.json({ error: "Not JSON" }, { status: 400, headers: NO_STORE }); }
	const method = String(input.method ?? "").toUpperCase();
	if (!METHODS.has(method)) return NextResponse.json({ error: "That method isn't relayed" }, { status: 400, headers: NO_STORE });
	let url: URL;
	try { url = new URL(String(input.url ?? "")); } catch { return NextResponse.json({ error: "Not an address" }, { status: 400, headers: NO_STORE }); }
	if (url.protocol !== "https:" || url.username || url.password) return NextResponse.json({ error: "Only https addresses" }, { status: 400, headers: NO_STORE });
	if (url.port && url.port !== "443" && Number(url.port) < 1024) return NextResponse.json({ error: "That port isn't relayed" }, { status: 400, headers: NO_STORE });
	// The name must resolve to public addresses only (no relaying into the server's own network).
	try {
		const host = url.hostname.replace(/^\[|\]$/g, "");
		const addresses = isIP(host) ? [host] : (await lookup(host, { all: true })).map((a) => a.address);
		if (!addresses.length || addresses.some(privateAddress)) return NextResponse.json({ error: "That address isn't reachable from Mailflare" }, { status: 400, headers: NO_STORE });
	} catch {
		return NextResponse.json({ error: `Couldn't find ${url.hostname}` }, { status: 502, headers: NO_STORE });
	}
	const headers: Record<string, string> = { "User-Agent": "Mailflare Tasks & Notes (CalDAV)", Accept: "application/xml, text/calendar, */*" };
	if (input.username !== undefined || input.password !== undefined) headers.Authorization = "Basic " + Buffer.from(`${input.username ?? ""}:${input.password ?? ""}`, "utf8").toString("base64");
	if (input.depth !== undefined) headers.Depth = String(input.depth);
	if (input.ifMatch) headers["If-Match"] = String(input.ifMatch);
	if (input.ifNoneMatch) headers["If-None-Match"] = String(input.ifNoneMatch);
	const body = input.body !== undefined ? String(input.body) : undefined;
	if (body !== undefined) {
		if (body.length > MAX_BODY) return NextResponse.json({ error: "Too large" }, { status: 413, headers: NO_STORE });
		headers["Content-Type"] = input.contentType || (body.trimStart().startsWith("<") ? "application/xml; charset=utf-8" : "text/calendar; charset=utf-8");
	}
	try {
		const res = await fetch(url, { method, headers, body, redirect: "manual", signal: AbortSignal.timeout(30_000) });
		const reader = res.body?.getReader();
		const chunks: Uint8Array[] = [];
		let size = 0;
		if (reader) for (;;) {
			const { done, value } = await reader.read();
			if (done) break;
			size += value.byteLength;
			if (size > MAX_ANSWER) { await reader.cancel().catch(() => undefined); return NextResponse.json({ error: "The answer is too large" }, { status: 502, headers: NO_STORE }); }
			chunks.push(value);
		}
		const text = new TextDecoder().decode(Buffer.concat(chunks.map((c) => Buffer.from(c))));
		return NextResponse.json({ status: res.status, etag: res.headers.get("etag"), location: res.headers.get("location"), contentType: res.headers.get("content-type"), body: text }, { headers: NO_STORE });
	} catch (error) {
		return NextResponse.json({ error: `Couldn't reach ${url.hostname}: ${(error as Error).message}` }, { status: 502, headers: NO_STORE });
	}
}
