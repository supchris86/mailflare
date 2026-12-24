// Post: wire Contacts into Mailflare's Calendar page (plugin-app-calendar v1.0.0) during the image build.
// Every edit in calendar-page-edits.json must match exactly once, or the build stops, so a new Calendar
// release can never be half-patched. Usage: node patch-calendar-page.mjs <plugin-app-calendar dir>
import { copyFileSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const dir = join(process.argv[2], "src/pages/(calendar)/calendar");
const page = join(dir, "page.tsx");
let src = readFileSync(page, "utf8");
for (const { old, new: next } of JSON.parse(readFileSync(join(here, "calendar-page-edits.json"), "utf8"))) {
	const n = src.split(old).length - 1;
	if (n !== 1) { console.error(`post calendar patch: expected 1 match, found ${n}: ${JSON.stringify(old.slice(0, 70))}`); process.exit(1); }
	src = src.replace(old, () => next);
}
writeFileSync(page, src);
copyFileSync(join(here, "post-contacts.tsx"), join(dir, "post-contacts.tsx"));
console.log("post calendar patch: OK");
