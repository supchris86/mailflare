// Embeds worker/tasks-notes.html into worker/WORKER.js, so the Worker stays a single file to deploy.
// Run after editing the page:  node tools/build-tasks-notes.mjs
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const workerPath = join(root, "worker", "WORKER.js");
const html = readFileSync(join(root, "worker", "tasks-notes.html"), "utf8");
const worker = readFileSync(workerPath, "utf8");
const start = "// <tasks-notes-html>";
const end = "// </tasks-notes-html>";
const a = worker.indexOf(start), b = worker.indexOf(end);
if (a < 0 || b < a) throw new Error("tasks-notes markers not found in WORKER.js");
const lineEnd = worker.indexOf("\n", a);
const block = worker.slice(a, lineEnd + 1) + "const TASKS_NOTES_HTML = " + JSON.stringify(html) + ";\n";
writeFileSync(workerPath, worker.slice(0, a) + block + worker.slice(b));
console.log("Embedded tasks-notes.html (" + html.length + " chars) into WORKER.js");
