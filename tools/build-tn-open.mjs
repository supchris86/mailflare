// Builds windows/frontend/lib/tn-open.ts (Tasks & Notes' open protocols) into worker/tasks-notes.html, between the
// "tn-open:begin" and "tn-open:end" markers, as a plain script that sets window.TnOpen. Run after changing tn-open.ts:
//   node tools/build-tn-open.mjs   (esbuild from windows/frontend/node_modules)
import { readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const require = createRequire(join(root, "windows/frontend/package.json"));
// esbuild from the frontend's packages, or from NODE_PATH.
const { buildSync } = require(require.resolve("esbuild", { paths: [join(root, "windows/frontend"), ...(process.env.NODE_PATH ?? "").split(":").filter(Boolean)] }));
const out = buildSync({ entryPoints: [join(root, "windows/frontend/lib/tn-open.ts")], bundle: true, format: "iife", globalName: "TnOpen", target: "es2020", write: false, legalComments: "none" });
const code = out.outputFiles[0].text.trim();
const file = join(root, "worker/tasks-notes.html");
const html = readFileSync(file, "utf8");
const begin = "/* tn-open:begin (built by tools/build-tn-open.mjs from windows/frontend/lib/tn-open.ts; don't edit here) */";
const end = "/* tn-open:end */";
const a = html.indexOf(begin), b = html.indexOf(end);
if (a < 0 || b < a) { console.error("tn-open markers not found in worker/tasks-notes.html"); process.exit(1); }
writeFileSync(file, html.slice(0, a + begin.length) + "\n" + code + "\n" + html.slice(b));
console.log(`tn-open: ${code.length} bytes into worker/tasks-notes.html`);
