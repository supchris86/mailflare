// Post: a PDF viewer in the web app's Drive preview (and shared links), like Post for Windows and Post Drive.
// Usage (in the image build, after the plugins are fetched and pdfjs-dist is installed):
//   node patch-drive-pdf.mjs <app root> <packages/plugin-app-drive> <post-web dir>
import { copyFileSync, cpSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const [root, plugin, postWeb] = process.argv.slice(2);
if (!root || !plugin || !postWeb) throw new Error("usage: patch-drive-pdf.mjs <root> <plugin dir> <post-web dir>");

// 1. The viewer component, next to Drive's preview.
const pages = join(plugin, "src/pages/(drive)");
copyFileSync(join(postWeb, "post-pdf-viewer.tsx"), join(pages, "post-pdf-viewer.tsx"));

// 2. Drive's preview shows PDFs in it instead of an iframe (which phones and the installed app download instead).
const previewPath = join(pages, "drive-preview.tsx");
let s = readFileSync(previewPath, "utf8");
if (!s.includes("PostPdfViewer")) {
	s = s.replace('import { canPreview } from "./drive-utils";', 'import { canPreview } from "./drive-utils";\nimport { PostPdfViewer } from "./post-pdf-viewer";');
	const iframe = "\treturn <iframe src={src}";
	if (!s.includes(iframe)) throw new Error("drive-preview.tsx: the iframe preview wasn't found");
	s = s.replace(iframe, '\tif (contentType === "application/pdf" || name.toLowerCase().endsWith(".pdf")) return <PostPdfViewer src={src} name={name} downloadHref={downloadHref} />;\n' + iframe);
	if (!s.includes("PostPdfViewer src=")) throw new Error("drive-preview.tsx: patch failed");
	writeFileSync(previewPath, s);
}

// 3. The plugin declares pdf.js (Mailflare only lets a plugin import its own dependencies).
const pkgPath = join(plugin, "package.json");
const pkg = JSON.parse(readFileSync(pkgPath, "utf8"));
pkg.dependencies = { ...(pkg.dependencies ?? {}), "pdfjs-dist": "6.4.299" };
writeFileSync(pkgPath, JSON.stringify(pkg, null, "\t") + "\n");

// 4. pdf.js's worker, character maps, fonts and decoders, served by the app itself (no CDN).
const dist = join(root, "node_modules/pdfjs-dist");
if (!existsSync(dist)) throw new Error("pdfjs-dist isn't installed");
const out = join(root, "public/post-pdfjs");
mkdirSync(out, { recursive: true });
copyFileSync(join(dist, "build/pdf.worker.min.mjs"), join(out, "pdf.worker.min.mjs"));
for (const d of ["cmaps", "standard_fonts", "wasm"]) if (existsSync(join(dist, d))) cpSync(join(dist, d), join(out, d), { recursive: true });
console.log("Post: PDF viewer added to Drive");
