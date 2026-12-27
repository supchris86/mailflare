// Post: the apps menu in the web app's header draws Post for Windows' icons (post-app-icons.tsx) instead of each
// app's picture. Each edit must match exactly once.
// Usage: node patch-apps-menu.mjs <core dir> <dir with post-app-icons.tsx>
import { copyFileSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const [core, ours] = process.argv.slice(2);
copyFileSync(join(ours, "post-app-icons.tsx"), join(core, "src/components/post-app-icons.tsx"));
// The picture icons (Contacts, Calendar, Tasks & Notes, Calls, Clock, Drive, Packages), served from /post-icons.
mkdirSync(join(core, "public/post-icons"), { recursive: true });
for (const f of readdirSync(join(ours, "post-icons"))) copyFileSync(join(ours, "post-icons", f), join(core, "public/post-icons", f));
const file = join(core, "src/components/apps-menu.tsx");
let src = readFileSync(file, "utf8");
const edits = [
	['import { AppIcon, ToolbarButton } from "@/design-system";', 'import { ToolbarButton } from "@/design-system";\nimport { PostAppIcon } from "@/components/post-app-icons";'],
	['<AppIcon src={icon} className="size-12" />', "<PostAppIcon href={href} labelKey={String(labelKey)} src={icon} />"],
];
for (const [from, to] of edits) {
	const n = src.split(from).length - 1;
	if (n !== 1) { console.error(`post apps menu patch: expected 1 match for ${JSON.stringify(from)}, found ${n}`); process.exit(1); }
	src = src.replace(from, to);
}
writeFileSync(file, src);
console.log("post apps menu patch: OK");
