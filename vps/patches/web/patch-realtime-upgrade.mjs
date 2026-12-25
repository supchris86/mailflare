// Post: fix the /api/realtime 502s. Next's custom server adds its own "upgrade" listener to the HTTP server after
// the first request. Mailflare's catch-all route src/app/api/[...path] matches /api/realtime, so Next ends the socket
// right away, while Mailflare's listener is still looking up the session (a signed-in cookie takes a few ms). Caddy
// then sees EOF and answers 502. Here only Mailflare's own listener(s) get upgrades; it already hands Next's dev HMR
// socket to app.getUpgradeHandler() itself. The anchor must match exactly once.
// Usage: node patch-realtime-upgrade.mjs <server/index.ts>
import { readFileSync, writeFileSync } from "node:fs";

const file = process.argv[2];
let src = readFileSync(file, "utf8");
const anchor = "\tserver.listen(port, host, () => {";
const n = src.split(anchor).length - 1;
if (n !== 1) { console.error(`post realtime patch: expected 1 match, found ${n}`); process.exit(1); }
const fix = [
	"\t// Post: only the listeners registered above handle upgrades (Next's own would end /api/realtime early).",
	"\t{",
	"\t\tconst ours = server.listeners(\"upgrade\").slice() as ((...args: unknown[]) => void)[];",
	"\t\tconst emit = server.emit.bind(server) as (event: string | symbol, ...args: unknown[]) => boolean;",
	"\t\tserver.emit = ((event: string | symbol, ...args: unknown[]) => {",
	"\t\t\tif (event !== \"upgrade\") return emit(event, ...args);",
	"\t\t\tfor (const listener of ours) listener(...args);",
	"\t\t\treturn ours.length > 0;",
	"\t\t}) as unknown as typeof server.emit;",
	"\t}",
	"",
].join("\n");
src = src.replace(anchor, fix + anchor);
writeFileSync(file, src);
console.log("post realtime patch: OK");
