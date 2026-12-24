// GET /api/post/places?q= — Post: real places for an event's location, as you type (Photon: OpenStreetMap data,
// no key). Asked from the server because the page's own policy allows no outside addresses.
import { NextResponse } from "next/server";
import { getEnv } from "@/lib/cloudflare";
import { getCurrentUser } from "@/lib/auth/cookies";

export async function GET(request: Request) {
	const env = getEnv();
	if (!(await getCurrentUser(env, request))) return NextResponse.json({ error: "Sign in to Mailflare first" }, { status: 401 });
	const q = (new URL(request.url).searchParams.get("q") ?? "").trim().slice(0, 200);
	if (q.length < 3) return NextResponse.json({ places: [] });
	try {
		const url = `https://photon.komoot.io/api/?limit=6&lang=en&q=${encodeURIComponent(q)}`;
		const res = await fetch(url, { headers: { "User-Agent": "Mailflare Calendar (Post)" }, signal: AbortSignal.timeout(8000) });
		const data = (await res.json()) as { features?: { properties?: Record<string, string> }[] };
		const places = (data.features ?? []).map((f) => {
			const p = f.properties ?? {};
			const street = [p.housenumber, p.street].filter(Boolean).join(" ");
			const region = [p.state, p.postcode].filter(Boolean).join(" ");
			const parts = [p.name !== street ? p.name : "", street, p.city || p.county, region, p.country].filter(Boolean) as string[];
			return { name: p.name || parts[0] || "", label: [...new Set(parts)].join(", ") };
		}).filter((p) => p.label);
		return NextResponse.json({ places }, { headers: { "Cache-Control": "private, max-age=300" } });
	} catch {
		return NextResponse.json({ places: [] });
	}
}
