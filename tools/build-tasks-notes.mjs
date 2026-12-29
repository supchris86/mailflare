// Embeds the app pages and their icons into worker/WORKER.js, so the Worker stays a single file to deploy:
// worker/tasks-notes.html (+ worker/tasks-notes-icons), worker/clock.html (+ worker/clock-icons), and the
// Calendar, Drive and Contacts app icons (worker/calendar-icons, worker/drive-icons, worker/contacts-icons), and the
// Contacts additions (worker/contacts-addon.js and .css).
// Run after editing a page or its icons:  node tools/build-tasks-notes.mjs
import { readFileSync, writeFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
// The shared header pieces (worker/mf-chrome.js), inlined where a page has <!--MF_CHROME--> (with the page's nonce).
const MF_CHROME_SCRIPT = "<script>" + readFileSync(join(root, "worker", "mf-chrome.txt"), "utf8") + "</script>";
const withChrome = (html) => html.replace("<!--MF_CHROME-->", () => MF_CHROME_SCRIPT.replace("<script>", '<script nonce="__NONCE__">'));
const workerPath = join(root, "worker", "WORKER.js");
function embed(worker, page, iconFolder, tag, htmlConst, iconsConst) {
  const html = withChrome(readFileSync(join(root, "worker", page), "utf8"));
  const iconDir = join(root, "worker", iconFolder);
  const icons = {};
  for (const f of readdirSync(iconDir).sort()) {
    if (f.endsWith(".png")) icons[f] = readFileSync(join(iconDir, f)).toString("base64");
  }
  icons["icon.svg"] = readFileSync(join(iconDir, "icon.svg"), "utf8");
  const start = "// <" + tag + ">";
  const end = "// </" + tag + ">";
  const a = worker.indexOf(start), b = worker.indexOf(end);
  if (a < 0 || b < a) throw new Error(tag + " markers not found in WORKER.js");
  const lineEnd = worker.indexOf("\n", a);
  const block = worker.slice(a, lineEnd + 1)
    + "const " + htmlConst + " = " + JSON.stringify(html) + ";\n"
    + "const " + iconsConst + " = " + JSON.stringify(icons) + ";\n";
  console.log("Embedded " + page + " (" + html.length + " chars) and " + Object.keys(icons).length + " icons into WORKER.js");
  return worker.slice(0, a) + block + worker.slice(b);
}

function readIcons(iconFolder) {
  const iconDir = join(root, "worker", iconFolder);
  const icons = {};
  for (const f of readdirSync(iconDir).sort()) {
    if (f.endsWith(".png")) icons[f] = readFileSync(join(iconDir, f)).toString("base64");
  }
  icons["icon.svg"] = readFileSync(join(iconDir, "icon.svg"), "utf8");
  return icons;
}

function embedAppIcons(worker) {
  const all = {};
  for (const app of ["calendar", "drive", "contacts"]) all[app] = readIcons(app + "-icons");
  const start = "// <app-icons>", end = "// </app-icons>";
  const a = worker.indexOf(start), b = worker.indexOf(end);
  if (a < 0 || b < a) throw new Error("app-icons markers not found in WORKER.js");
  const lineEnd = worker.indexOf("\n", a);
  console.log("Embedded Calendar, Drive and Contacts icons into WORKER.js");
  return worker.slice(0, lineEnd + 1) + "const APP_ICONS = " + JSON.stringify(all) + ";\n" + worker.slice(b);
}

function embedContactsAddon(worker) {
  const js = readFileSync(join(root, "worker", "contacts-addon.js"), "utf8");
  const css = readFileSync(join(root, "worker", "contacts-addon.css"), "utf8");
  const start = "// <contacts-addon>", end = "// </contacts-addon>";
  const a = worker.indexOf(start), b = worker.indexOf(end);
  if (a < 0 || b < a) throw new Error("contacts-addon markers not found in WORKER.js");
  const lineEnd = worker.indexOf("\n", a);
  console.log("Embedded contacts-addon.js (" + js.length + " chars) and contacts-addon.css into WORKER.js");
  return worker.slice(0, lineEnd + 1) + "const CONTACTS_ADDON_JS = " + JSON.stringify(js) + ";\nconst CONTACTS_ADDON_CSS = " + JSON.stringify(css) + ";\n" + worker.slice(b);
}

// Earth's public site (earth.williamsfyi.com): every file in worker/earth-site, text as-is, images as base64.
function embedEarthSite(worker) {
  const dir = join(root, "worker", "earth-site");
  const files = {};
  for (const f of readdirSync(dir).sort()) {
    const data = readFileSync(join(dir, f));
    files[f] = /\.(png|jpg|ico)$/.test(f) ? { b64: data.toString("base64") } : { text: data.toString("utf8") };
  }
  const start = "// <earth-site>", end = "// </earth-site>";
  const a = worker.indexOf(start), b = worker.indexOf(end);
  if (a < 0 || b < a) throw new Error("earth-site markers not found in WORKER.js");
  const lineEnd = worker.indexOf("\n", a);
  console.log("Embedded the Earth site (" + Object.keys(files).length + " files) into WORKER.js");
  return worker.slice(0, lineEnd + 1) + "const EARTH_SITE = " + JSON.stringify(files) + ";\n" + worker.slice(b);
}

// Post's privacy policy (williamsfyi.com/post/privacy), from site/post-privacy.html.
function embedPostPrivacy(worker) {
  const html = readFileSync(join(root, "site", "post-privacy.html"), "utf8");
  const start = "// <post-privacy>", end = "// </post-privacy>";
  const a = worker.indexOf(start), b = worker.indexOf(end);
  if (a < 0 || b < a) throw new Error("post-privacy markers not found in WORKER.js");
  const lineEnd = worker.indexOf("\n", a);
  console.log("Embedded Post's privacy policy (" + html.length + " chars) into WORKER.js");
  return worker.slice(0, lineEnd + 1) + "const POST_PRIVACY_HTML = " + JSON.stringify(html) + ";\n" + worker.slice(b);
}

// Post's home page (post.williamsfyi.com), from worker/post-site/.
function embedPostSite(worker) {
  const dir = join(root, "worker", "post-site");
  const files = {};
  for (const f of readdirSync(dir).sort()) {
    const data = readFileSync(join(dir, f));
    files[f] = /\.(png|webp|woff2)$/.test(f) ? { b64: data.toString("base64") } : { text: data.toString("utf8") };
  }
  const start = "// <post-site>", end = "// </post-site>";
  const a = worker.indexOf(start), b = worker.indexOf(end);
  if (a < 0 || b < a) throw new Error("post-site markers not found in WORKER.js");
  const lineEnd = worker.indexOf("\n", a);
  console.log("Embedded the Post site (" + Object.keys(files).length + " files) into WORKER.js");
  return worker.slice(0, lineEnd + 1) + "const POST_SITE = " + JSON.stringify(files) + ";\n" + worker.slice(b);
}

// Post's icons for mail.williamsfyi.com, from worker/mail-icons/.
function embedMailIcons(worker) {
  const dir = join(root, "worker", "mail-icons");
  const icons = {};
  for (const f of readdirSync(dir).sort()) if (f.endsWith(".png")) icons[f] = readFileSync(join(dir, f)).toString("base64");
  const start = "// <mail-icons>", end = "// </mail-icons>";
  const a = worker.indexOf(start), b = worker.indexOf(end);
  if (a < 0 || b < a) throw new Error("mail-icons markers not found in WORKER.js");
  const lineEnd = worker.indexOf("\n", a);
  console.log("Embedded " + Object.keys(icons).length + " Post icons into WORKER.js");
  return worker.slice(0, lineEnd + 1) + "const MAIL_ICONS = " + JSON.stringify(icons) + ";\n" + worker.slice(b);
}

// Leaves a marked block with only `body` (used for a retired app whose names the Worker still declares).
function emptyBlock(worker, tag, body) {
  const start = "// <" + tag + ">", end = "// </" + tag + ">";
  const a = worker.indexOf(start), b = worker.indexOf(end);
  if (a < 0 || b < a) return worker;
  const lineEnd = worker.indexOf("\n", a);
  return worker.slice(0, lineEnd + 1) + body + worker.slice(b);
}

let worker = readFileSync(workerPath, "utf8");
worker = embedAppIcons(worker);
worker = embedEarthSite(worker);
worker = embedPostPrivacy(worker);
worker = embedPostSite(worker);
worker = embedMailIcons(worker);
worker = embedContactsAddon(worker);
worker = embed(worker, "tasks-notes.html", "tasks-notes-icons", "tasks-notes-html", "TASKS_NOTES_HTML", "TASKS_NOTES_ICONS");
worker = embed(worker, "clock.html", "clock-icons", "clock-html", "CLOCK_HTML", "CLOCK_ICONS");
// Photos is retired (Immich on Home Assistant took its place): its page and icons are no longer embedded.
worker = emptyBlock(worker, "photos-html", 'const PHOTOS_HTML = "";\nconst PHOTOS_ICONS = {};\n');
writeFileSync(workerPath, worker);
