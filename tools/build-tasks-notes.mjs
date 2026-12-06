// Embeds worker/tasks-notes.html and its app icons (worker/tasks-notes-icons) into worker/WORKER.js, so the
// Worker stays a single file to deploy. Run after editing the page or icons:  node tools/build-tasks-notes.mjs
import { readFileSync, writeFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const workerPath = join(root, "worker", "WORKER.js");
const html = readFileSync(join(root, "worker", "tasks-notes.html"), "utf8");
const iconDir = join(root, "worker", "tasks-notes-icons");
const icons = {};
for (const f of readdirSync(iconDir).sort()) {
  if (f.endsWith(".png")) icons[f] = readFileSync(join(iconDir, f)).toString("base64");
}
icons["icon.svg"] = readFileSync(join(iconDir, "icon.svg"), "utf8");

const worker = readFileSync(workerPath, "utf8");
const start = "// <tasks-notes-html>";
const end = "// </tasks-notes-html>";
const a = worker.indexOf(start), b = worker.indexOf(end);
if (a < 0 || b < a) throw new Error("tasks-notes markers not found in WORKER.js");
const lineEnd = worker.indexOf("\n", a);
const block = worker.slice(a, lineEnd + 1)
  + "const TASKS_NOTES_HTML = " + JSON.stringify(html) + ";\n"
  + "const TASKS_NOTES_ICONS = " + JSON.stringify(icons) + ";\n";
writeFileSync(workerPath, worker.slice(0, a) + block + worker.slice(b));
console.log("Embedded tasks-notes.html (" + html.length + " chars) and " + Object.keys(icons).length + " icons into WORKER.js");
