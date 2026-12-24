// POST /api/auth/sso/grant — the approval page (signed in by cookie) asks for a one-time code for an app.
import { NextResponse } from "next/server";
import { getEnv } from "@/lib/cloudflare";
import { getCurrentUser } from "@/lib/auth/cookies";
import { createLoginChallenge } from "@/lib/auth/login-challenge";
import { cleanDeviceName, seal, ssoClient } from "@/lib/post-sso";

const json = (body: unknown, status = 200) => NextResponse.json(body, { status, headers: { "Cache-Control": "no-store" } });

export async function POST(request: Request) {
	const env = getEnv();
	const user = await getCurrentUser(env, request);
	if (!user) return json({ error: "Sign in to Mailflare first" }, 401);
	let body: Record<string, unknown>;
	try {
		body = (await request.json()) as Record<string, unknown>;
	} catch {
		return json({ error: "Invalid request" }, 400);
	}
	const clientId = String(body.clientId ?? "");
	const redirectUri = String(body.redirectUri ?? "");
	const codeChallenge = String(body.codeChallenge ?? "");
	const client = ssoClient(clientId, redirectUri);
	if (!client) return json({ error: "Unknown app" }, 400);
	if (!/^[A-Za-z0-9_-]{43,128}$/.test(codeChallenge)) return json({ error: "Invalid request" }, 400);
	const challenge = await createLoginChallenge(env, user.id);
	const code = await seal({ t: challenge, c: clientId, r: redirectUri, p: codeChallenge, d: cleanDeviceName(body.deviceName, client.name) });
	return json({ code });
}
