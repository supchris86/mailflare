// POST /api/auth/sso/token — the app trades its one-time code and PKCE verifier for a device key and a session.
import { NextResponse } from "next/server";
import { eq } from "drizzle-orm";
import { getEnv } from "@/lib/cloudflare";
import { getDb } from "@/db";
import { apiKeys, users } from "@/db/schema";
import { generateAppPassword, scopesToJson } from "@/lib/api-keys";
import { isDavEnabled } from "@/lib/dav/settings";
import { newId } from "@/lib/ids";
import { consumeLoginChallenge, getLoginChallengeUserId } from "@/lib/auth/login-challenge";
import { createDeviceKey } from "@/lib/auth/device-keys";
import { createSession } from "@/lib/auth/session";
import { recordAuthActivity } from "@/lib/auth/activity";
import { sha256b64url, ssoClient, unseal } from "@/lib/post-sso";

const json = (body: unknown, status = 200) => NextResponse.json(body, { status, headers: { "Cache-Control": "no-store" } });

export async function POST(request: Request) {
	const env = getEnv();
	let body: Record<string, unknown>;
	try {
		body = (await request.json()) as Record<string, unknown>;
	} catch {
		return json({ error: "Invalid request" }, 400);
	}
	const sealed = await unseal(String(body.code ?? ""));
	const verifier = String(body.codeVerifier ?? "");
	const expired = () => json({ error: "This sign-in has expired. Start again." }, 400);
	const client = sealed && sealed.c === body.clientId && sealed.r === body.redirectUri ? ssoClient(sealed.c, sealed.r) : null;
	if (!sealed || !client) return expired();
	if (!/^[A-Za-z0-9._~-]{43,128}$/.test(verifier) || (await sha256b64url(verifier)) !== sealed.p) return expired();
	const userId = await getLoginChallengeUserId(env, sealed.t);
	if (!userId || !(await consumeLoginChallenge(env, sealed.t))) return expired();
	const [user] = await getDb(env).select({ email: users.email, disabled: users.disabled, deletedAt: users.deletedAt }).from(users).where(eq(users.id, userId)).limit(1);
	if (!user || user.disabled || user.deletedAt) return json({ error: "Account disabled" }, 403);
	if (client.grants === "dav" && !(await isDavEnabled(env))) return json({ error: "Calendars and contacts (CalDAV/CardDAV) are turned off on this Mailflare. An administrator can turn them on in Settings." }, 409);
	// Calendar and Contacts sync over CalDAV/CardDAV, which only app passwords open; mail apps get a device key.
	let device: { id: string; key: string } = { id: "", key: "" };
	if (client.grants === "dav") {
		const { fullKey, prefix, hash, sha256 } = await generateAppPassword();
		const id = newId("key");
		await getDb(env).insert(apiKeys).values({ id, kind: "app", userId, name: sealed.d.slice(0, 100), prefix, keyHash: hash, keySha256: sha256, scopes: scopesToJson(["dav"]), mailboxScopeEnabled: false });
		device = { id, key: fullKey };
	} else if (client.grants !== "session") device = await createDeviceKey(env, userId, sealed.d);
	const session = await createSession(env, userId);
	await recordAuthActivity(env, { action: "auth.device_login", userId, request });
	const origin = env.APP_URL?.trim().replace(/\/+$/, "") || new URL(request.url).origin;
	return json({ ok: true, kind: client.grants ?? "device", davUrl: `${origin}/dav/`, key: device.key, keyId: device.id, session, email: user.email, sessionUrl: `${origin}/jmap/session` });
}
