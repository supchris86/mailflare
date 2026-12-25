// /api/post/meeting — Post: a video call for a calendar event made in Post's own Calendar (which saves events over
// CalDAV, so Mailflare's "Add video call" on the Calendar page never sees them). Like that, the room belongs to the
// event: it is not one of the week-long "Start a call" rooms, so its link keeps working until the event is over or
// the room is deleted. One room per event: the same `ref` (the event's UID) gives back the same room.
//   POST   { ref, title, startsAt, endsAt, video? }  →  { meetingId, joinUrl }
//   DELETE ?ref=<event UID>                          →  204 (the event was deleted or its call taken off)
import { NextResponse } from "next/server";
import { getEnv } from "@/lib/cloudflare";
import { getCurrentUser } from "@/lib/auth/cookies";
import { deleteMeeting, ensureMeetingLink, findMeetingByRequest } from "@/lib/meetings/service";
import { MeetingError } from "@/lib/meetings/utils";

/** The event's UID as a request id: letters, digits, - and _ only, 8 to 100 of them. */
function requestIdOf(ref: unknown): string | null {
	if (typeof ref !== "string") return null;
	const id = `post-${ref.replace(/[^A-Za-z0-9_-]/g, "_")}`.slice(0, 100);
	return id.length >= 8 ? id : null;
}

export async function POST(request: Request) {
	const env = getEnv();
	const user = await getCurrentUser(env, request);
	if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
	const body = (await request.json().catch(() => null)) as { ref?: unknown; title?: unknown; startsAt?: unknown; endsAt?: unknown; video?: unknown } | null;
	const requestId = requestIdOf(body?.ref);
	const startsAt = new Date(Number(body?.startsAt));
	const endsAt = new Date(Number(body?.endsAt));
	if (!requestId || Number.isNaN(startsAt.getTime()) || Number.isNaN(endsAt.getTime()) || endsAt <= startsAt) {
		return NextResponse.json({ error: "Give the event's ref, start and end." }, { status: 400 });
	}
	const title = typeof body?.title === "string" && body.title.trim() ? body.title.trim().slice(0, 200) : "Video call";
	try {
		const link = await ensureMeetingLink(env, { userId: user.id, eventRef: `post:${requestId}`, requestId, title, startsAt, endsAt, video: body?.video !== false });
		return NextResponse.json({ meetingId: link.meetingId, joinUrl: link.joinUrl });
	} catch (error) {
		if (error instanceof MeetingError) return NextResponse.json({ error: error.message, code: error.code }, { status: error.code === "provider_failed" ? 502 : error.code === "bad_request" ? 400 : 409 });
		throw error;
	}
}

export async function DELETE(request: Request) {
	const env = getEnv();
	const user = await getCurrentUser(env, request);
	if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
	const requestId = requestIdOf(new URL(request.url).searchParams.get("ref"));
	if (!requestId) return NextResponse.json({ error: "ref is required" }, { status: 400 });
	const found = await findMeetingByRequest(env, user.id, requestId);
	if (found) await deleteMeeting(env, user.id, found.meetingId);
	return new Response(null, { status: 204 });
}
