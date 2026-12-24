// Post: a reminder set in a CalDAV app (Post for Windows, Post Calendar, phones) becomes the event's Mailflare
// reminder, so the web Calendar shows it and Mailflare's push reminders fire. Mailflare v0.6.5's Calendar plugin keeps
// the app's VALARM only in the stored text and leaves reminder_minutes as it was. Rule here: the main event's first
// VALARM with a trigger at or before the start (up to a week) sets the reminder; no such alarm clears it. Mailflare
// already writes its reminder back as that first alarm, so both sides agree.
// Every edit must match exactly once, or the image build stops. Usage: node patch-calendar-dav.mjs <plugin-app-calendar dir>
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const file = join(process.argv[2], "src/dav/calendar-write.ts");
let src = readFileSync(file, "utf8");

const helper = `
// Post: the reminder a CalDAV app set (see vps/patches/web/patch-calendar-dav.mjs in the Post repository).
function postClientReminder(body: string): number | null {
	const calendar = readComponent(body, "VCALENDAR");
	const master = calendar?.children.find((child) => child.name === "VEVENT" && !firstProp(child, "RECURRENCE-ID"));
	const alarm = master?.children.find((child) => child.name === "VALARM");
	const trigger = alarm ? firstProp(alarm, "TRIGGER") : undefined;
	if (!trigger) return null;
	const params = Object.fromEntries(Object.entries(trigger.params ?? {}).map(([key, value]) => [key.toUpperCase(), String(value).toUpperCase()]));
	if (params.VALUE === "DATE-TIME" || params.RELATED === "END") return null;
	const m = /^([+-])?P(?:(\\d+)W)?(?:(\\d+)D)?(?:T(?:(\\d+)H)?(?:(\\d+)M)?(?:(\\d+)S)?)?$/i.exec(trigger.value.trim());
	if (!m) return null;
	const minutes = Number(m[2] ?? 0) * 10080 + Number(m[3] ?? 0) * 1440 + Number(m[4] ?? 0) * 60 + Number(m[5] ?? 0) + Math.ceil(Number(m[6] ?? 0) / 60);
	if (m[1] !== "-" && minutes !== 0) return null;
	return minutes <= 10080 ? minutes : null;
}
function postReminderColumns(body: string, old: { reminderMinutes?: number | null } | undefined) {
	const reminderMinutes = postClientReminder(body);
	return reminderMinutes === (old?.reminderMinutes ?? null) ? { reminderMinutes } : { reminderMinutes, lastRemindedStart: null };
}
`;

const edits = [
	['import { rowsHash } from "./calendar-merge";\n',
	 'import { rowsHash } from "./calendar-merge";\nimport { firstProp, readComponent } from "@mailflare/plugin-sdk/host/lib/dav/content-lines";\n'],
	["const ROWS_PER_INSERT = 3;\n", "const ROWS_PER_INSERT = 3;\n" + helper],
	["		repeat: parsed.master.repeat,\n", "		repeat: parsed.master.repeat,\n		...postReminderColumns(body, old),\n"],
];
for (const [old, next] of edits) {
	const n = src.split(old).length - 1;
	if (n !== 1) { console.error(`post calendar dav patch: expected 1 match, found ${n}: ${JSON.stringify(old.slice(0, 70))}`); process.exit(1); }
	src = src.replace(old, () => next);
}
writeFileSync(file, src);
console.log("post calendar dav patch: OK");
