// Post: Tasks & Notes over CalDAV. Copies post-tasks-dav.ts into the DAV code and wires it into the handler (and adds the
// CalDAV relay route, post-caldav-proxy.route.ts): its
// collections are listed in the calendar home and its paths are answered before the calendar code.
// Every edit must match exactly once, or the image build stops. Usage: node patch-tasks-dav.mjs <upstream dir> <patches dir>
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const [root, patches] = process.argv.slice(2);
copyFileSync(join(patches, "post-tasks-dav.ts"), join(root, "src/lib/dav/post-tasks.ts"));
// The CalDAV relay the web page and Post for Windows use for other CalDAV servers.
mkdirSync(join(root, "src/app/api/post-tasks/caldav"), { recursive: true });
copyFileSync(join(patches, "post-caldav-proxy.route.ts"), join(root, "src/app/api/post-tasks/caldav/route.ts"));
const file = join(root, "src/lib/dav/handler.ts");
let src = readFileSync(file, "utf8");
const edits = [
	['import { handleReport } from "./reports";\n',
	 'import { handleReport } from "./reports";\nimport { postTasksDav, postTasksHome } from "./post-tasks";\n'],
	['	if (request.method === "MKCALENDAR" || request.method === "MKCOL") return text(403, "Collections cannot be created");\n',
	 '	// Post: Tasks & Notes collections (and new lists) in the calendar home.\n	if (switches.calendar && auth.user.calendarEnabled) {\n		const tasks = await postTasksDav(request, env, pathname, auth);\n		if (tasks) return tasks;\n	}\n	if (request.method === "MKCALENDAR" || request.method === "MKCOL") return text(403, "Collections cannot be created");\n'],
	['	if (target.kind === "home" && depth === "1") responses.push(await selectProps(wanted, { href: collectionPath(target.area!, ctx.userId), props: collectionProperties(target.area!, ctx) }));\n',
	 '	if (target.kind === "home" && depth === "1") responses.push(await selectProps(wanted, { href: collectionPath(target.area!, ctx.userId), props: collectionProperties(target.area!, ctx) }));\n	if (target.kind === "home" && depth === "1" && target.area === "calendars") responses.push(...(await postTasksHome(env, auth, wanted)));\n'],
	['const ALLOW = "OPTIONS, PROPFIND, REPORT, GET, HEAD, PUT, DELETE";\n',
	 'const ALLOW = "OPTIONS, PROPFIND, PROPPATCH, REPORT, GET, HEAD, PUT, DELETE, MKCALENDAR";\n'],
];
for (const [old, next] of edits) {
	const n = src.split(old).length - 1;
	if (n !== 1) { console.error(`post tasks dav patch: expected 1 match, found ${n}: ${JSON.stringify(old.slice(0, 70))}`); process.exit(1); }
	src = src.replace(old, () => next);
}
writeFileSync(file, src);
console.log("post tasks dav patch: OK");
