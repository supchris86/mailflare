// Post: Mailflare's launcher (/launch) becomes Post's home page (post-home-page.tsx), and its header shows the apps
// grid button (it was hidden because the page itself was the grid). Each edit must match exactly once.
// Usage: node patch-launcher.mjs <plugin-app-launcher dir> <post-home-page.tsx>
import { copyFileSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const dir = process.argv[2];
copyFileSync(process.argv[3], join(dir, "src/pages/launcher/page.tsx"));
const layout = join(dir, "src/pages/layout.tsx");
let src = readFileSync(layout, "utf8");
const old = "<MailboxSelector hideApps />";
const n = src.split(old).length - 1;
if (n !== 1) { console.error(`post launcher patch: expected 1 match, found ${n}`); process.exit(1); }
src = src.replace(old, "<MailboxSelector />");
writeFileSync(layout, src);
console.log("post launcher patch: OK");
