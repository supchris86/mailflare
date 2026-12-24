// GET /api/post/people — Post: the signed-in person's contacts (their CardDAV cards) for the Calendar page:
// names, emails, phones, addresses and birthdays/anniversaries. Read-only; nothing leaves Mailflare.
import { NextResponse } from "next/server";
import { and, eq } from "drizzle-orm";
import { getEnv } from "@/lib/cloudflare";
import { getCurrentUser } from "@/lib/auth/cookies";
import { getDb } from "@/db";
import { davCards } from "@/db/schema";
import { addressBookCollectionId } from "@/lib/dav/changes";

type Day = { month: number; day: number; year?: number };
type Person = { id: string; name: string; emails: string[]; phones: string[]; addresses: { label: string; address: string }[]; birthday?: Day; anniversary?: Day };

const unescape = (v: string) => v.replace(/\\n/gi, "\n").replace(/\\([,;\\])/g, "$1");

function day(value: string): Day | undefined {
	const v = value.trim().replace(/T.*$/, "");
	const m = /^(?:(\d{4})|--)-?(\d{2})-?(\d{2})$/.exec(v);
	if (!m) return undefined;
	const month = Number(m[2]), d = Number(m[3]);
	if (month < 1 || month > 12 || d < 1 || d > 31) return undefined;
	return m[1] ? { month, day: d, year: Number(m[1]) } : { month, day: d };
}

function parse(id: string, body: string): Person | null {
	const lines = body.replace(/\r?\n[ \t]/g, "").split(/\r?\n/);
	const p: Person = { id, name: "", emails: [], phones: [], addresses: [] };
	let n = "";
	for (const line of lines) {
		const colon = line.indexOf(":");
		if (colon < 0) continue;
		const head = line.slice(0, colon), value = line.slice(colon + 1);
		const [rawProp, ...params] = head.split(";");
		const prop = rawProp.split(".").pop()!.toUpperCase();
		const type = params.join(";").toLowerCase();
		if (prop === "FN") p.name = unescape(value).trim();
		else if (prop === "N") n = value.split(";").slice(0, 2).reverse().map(unescape).join(" ").trim();
		else if (prop === "EMAIL" && value.trim()) p.emails.push(value.trim().toLowerCase());
		else if (prop === "TEL" && value.trim()) p.phones.push(value.trim().replace(/^tel:/i, ""));
		else if (prop === "ADR") {
			const parts = value.split(";").map(unescape).map((s) => s.trim());
			const address = [parts[2], parts[3], [parts[4], parts[5]].filter(Boolean).join(" "), parts[6]].filter(Boolean).join(", ");
			if (address) p.addresses.push({ label: type.includes("work") ? "Work" : type.includes("home") ? "Home" : "Address", address });
		} else if (prop === "BDAY") p.birthday = day(value);
		else if (prop === "ANNIVERSARY" || prop === "X-ANNIVERSARY") p.anniversary = day(value);
	}
	if (!p.name) p.name = n || p.emails[0] || p.phones[0] || "";
	return p.name ? p : null;
}

export async function GET(request: Request) {
	const env = getEnv();
	const user = await getCurrentUser(env, request);
	if (!user) return NextResponse.json({ error: "Sign in to Mailflare first" }, { status: 401 });
	const rows = await getDb(env)
		.select({ id: davCards.id, body: davCards.body })
		.from(davCards)
		.where(and(eq(davCards.userId, user.id), eq(davCards.collectionId, addressBookCollectionId(user.id))))
		.limit(5000);
	const people = rows.map((r) => parse(r.id, r.body)).filter((p): p is Person => !!p);
	return NextResponse.json({ people }, { headers: { "Cache-Control": "private, no-store" } });
}
