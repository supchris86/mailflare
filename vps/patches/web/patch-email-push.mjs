// Post: Mailflare's JMAP push stream (/jmap/eventsource, Email plugin) checks for changes every `ping` seconds. When one
// check throws (a busy database, a dropped connection), v1.0.x stops checking but leaves the stream open, so clients such
// as Post for Windows sit on a silent connection and never hear of new mail. Here a failed check closes the stream
// instead, and the client reconnects and resyncs. The edit must match exactly once, or the image build stops.
// Usage: node patch-email-push.mjs <plugin-app-email dir>
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const file = join(process.argv[2], "src/jmap/handler.ts");
let src = readFileSync(file, "utf8");
const old = "void emit().catch(() => { stopped = true; })";
const next = "void emit().catch(() => { if (stopped) return; stopped = true; try { controller.close(); } catch {} })";
const n = src.split(old).length - 1;
if (n !== 1) { console.error(`post email push patch: expected 1 match, found ${n}`); process.exit(1); }
src = src.replace(old, () => next);
writeFileSync(file, src);
console.log("post email push patch: OK");
