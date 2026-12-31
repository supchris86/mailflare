// POST /api/auth/sso/renew — Post's apps get a fresh session for Drive and the plugins from the device key their
// mail sign-in already holds (Authorization: Bearer <device key>). "Sign in with Mailflare" gives both at once; the
// session runs out after 30 days, the device key doesn't, so with this signing in to mail is signing in to Tasks &
// Notes, Contacts, Drive, Clock and Packages too, without asking for the password again. Only device keys (never
// app passwords or MCP keys) are accepted, and revoking the device in Settings → Devices ends this as well.
import { NextResponse } from "next/server";
import { getEnv } from "@/lib/cloudflare";
import { authenticateApiKeyValue } from "@/lib/api/key-auth";
import { createSession } from "@/lib/auth/session";
import { recordAuthActivity } from "@/lib/auth/activity";

const json = (body: unknown, status = 200) => NextResponse.json(body, { status, headers: { "Cache-Control": "no-store" } });

export async function POST(request: Request) {
	const env = getEnv();
	const auth = request.headers.get("Authorization") ?? "";
	if (!auth.startsWith("Bearer ")) return json({ error: "Unauthorized" }, 401);
	const who = await authenticateApiKeyValue(env, auth.slice(7), { kind: "device", scope: "jmap" });
	if (!who) return json({ error: "Unauthorized" }, 401);
	const session = await createSession(env, who.userId);
	await recordAuthActivity(env, { action: "auth.device_login", userId: who.userId, request });
	return json({ ok: true, session, email: who.email });
}
