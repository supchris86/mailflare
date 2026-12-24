// /api/auth/sso/web — signs an app's built-in browser views in to Mailflare (Post for Windows' plugins).
// POST (with the app's own session as Bearer) gives a one-time ticket; GET ?ticket=&next= sets a fresh session
// cookie in that browser view and goes on to `next`. The session itself never appears in an address.
import { NextResponse } from "next/server";
import { getEnv } from "@/lib/cloudflare";
import { getCurrentUser } from "@/lib/auth/cookies";
import { consumeLoginChallenge, createLoginChallenge, getLoginChallengeUserId } from "@/lib/auth/login-challenge";
import { createSession, SESSION_COOKIE } from "@/lib/auth/session";
import { seal, unseal } from "@/lib/post-sso";

export async function POST(request: Request) {
	const env = getEnv();
	if (!(request.headers.get("Authorization") ?? "").startsWith("Bearer ")) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
	const user = await getCurrentUser(env, request);
	if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
	const ticket = await seal({ t: await createLoginChallenge(env, user.id), k: "web" });
	return NextResponse.json({ ticket }, { headers: { "Cache-Control": "no-store" } });
}

export async function GET(request: Request) {
	const env = getEnv();
	const url = new URL(request.url);
	const nextRaw = url.searchParams.get("next") ?? "/";
	const next = nextRaw.startsWith("/") && !nextRaw.startsWith("//") && !nextRaw.includes("\\") ? nextRaw : "/";
	const origin = env.APP_URL?.trim().replace(/\/+$/, "") || url.origin;
	const sealed = await unseal(url.searchParams.get("ticket") ?? "");
	const userId = sealed?.k === "web" ? await getLoginChallengeUserId(env, sealed.t) : null;
	if (!sealed || !userId || !(await consumeLoginChallenge(env, sealed.t))) return NextResponse.redirect(`${origin}${next}`, 302);
	const token = await createSession(env, userId);
	const response = NextResponse.redirect(`${origin}${next}`, 302);
	response.headers.set("Cache-Control", "no-store");
	response.cookies.set(SESSION_COOKIE, token, { httpOnly: true, secure: process.env.NODE_ENV === "production", sameSite: "lax", path: "/", maxAge: 60 * 60 * 24 * 30 });
	return response;
}
