// POST /api/post/contacts-reseed — Post: copy the person's curated contacts into their CardDAV address book again.
//
// Mailflare puts only contacts typed into its Contacts page ("manual") into CardDAV, once, when CalDAV/CardDAV is
// turned on. The server image patches the Contacts plugin so imported contacts count too (vps/patches/sso, see the
// workflow); this route restarts that copying for the signed-in person, so contacts imported since then come along.
// Copying then runs a chunk at a time on the next CardDAV reads and Mailflare's 5-minute job. Contacts that already
// have a card are skipped. Post for Windows asks for it once each time it starts.
import { NextResponse } from "next/server";
import { and, eq } from "drizzle-orm";
import { getEnv } from "@/lib/cloudflare";
import { getCurrentUser } from "@/lib/auth/cookies";
import { getDb } from "@/db";
import { davCollections } from "@/db/schema";
import { addressBookCollectionId } from "@/lib/dav/changes";

export async function POST(request: Request) {
	const env = getEnv();
	const user = await getCurrentUser(env, request);
	if (!user) return NextResponse.json({ error: "Sign in to Mailflare first" }, { status: 401 });
	await getDb(env)
		.update(davCollections)
		.set({ seededAt: null, seedCursor: null })
		.where(and(eq(davCollections.id, addressBookCollectionId(user.id)), eq(davCollections.userId, user.id)));
	return NextResponse.json({ ok: true }, { headers: { "Cache-Control": "no-store" } });
}
