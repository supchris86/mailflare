// Post: the web app catches up with Post for Windows. (1) "Attach from Drive" in compose (core compose-form.tsx),
// (2) the package card on shipping emails (plugin-app-email's message page). Each edit must match exactly once.
// Usage: node patch-post-catchup.mjs core <mailflare root> <post-web dir>   (on the checkout, before the image build)
//        node patch-post-catchup.mjs email <plugin-app-email dir> <post-web dir>   (in the Dockerfile, after the plugins download)
import { copyFileSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const [mode, dir, web] = process.argv.slice(2);
function edit(file, pairs) {
  let src = readFileSync(file, "utf8");
  for (const [old, add, where] of pairs) {
    const n = src.split(old).length - 1;
    if (n !== 1) { console.error(`post catch-up patch: ${file}: expected 1 match of ${JSON.stringify(old.slice(0, 60))}, found ${n}`); process.exit(1); }
    src = src.replace(old, where === "before" ? add + old : where === "replace" ? add : old + add);
  }
  writeFileSync(file, src);
}

if (mode === "core") {
const root = dir;
copyFileSync(join(web, "post-drive-attach.tsx"), join(root, "src/components/compose/post-drive-attach.tsx"));
edit(join(root, "src/components/compose/compose-form.tsx"), [
  ['import { Tooltip } from "@/components/ui/tooltip";\n', 'import { PostDriveAttach } from "./post-drive-attach";\n', "after"],
  ["<ComposePluginToolbar options={pluginOptions}", "<PostDriveAttach disabled={loading || loadingDraft} onFiles={(files) => addAttachments(files)} />\n\t\t\t\t\t\t\t", "before"],
]);
} else {
const email = dir;
copyFileSync(join(web, "post-package-card.tsx"), join(email, "src/system/components/messages/post-package-card.tsx"));
edit(join(email, "src/system/components/messages/message-detail-page.tsx"), [
  ['import { MessageInviteCard } from "../message-invite-card";\n', 'import { PostPackageCard } from "./post-package-card";\n', "after"],
  [
    'className={clsx("sm:ml-[var(--reader-indent,30px)] mx-4 mb-3 sm:mr-6")} />',
    '\n      <PostPackageCard key={`pkg-${message.id}`} messageId={message.id} subject={message.subject} from={message.fromAddr} text={body?.textBody} html={body?.htmlBody} className={clsx("sm:ml-[var(--reader-indent,30px)] mx-4 mb-1 sm:mr-6")} />',
    "after",
  ],
]);
}
// Outlook touches in the email plugin: Focused / Other tabs over the inbox, and Outlook's keys.
if (mode === "email") {
  const email = dir;
  copyFileSync(join(web, "post-outlook.tsx"), join(email, "src/system/components/messages/post-outlook.tsx"));
  edit(join(email, "src/system/components/messages/message-folder-page.tsx"), [
    ["export function MessageFolderPage({", 'import { PostFocusedTabs } from "./post-outlook";\nimport { useShortcuts as usePostShortcuts } from "@mailflare/plugin-sdk/host/components/shortcuts";\n\n', "before"],
    ["\treturn (\n\t\t<div className=\"flex h-full min-h-0 flex-col\">\n\t\t\t<div ref={topHeaderRef}", "", "after"],
  ]);
  let page = readFileSync(join(email, "src/system/components/messages/message-folder-page.tsx"), "utf8");
  const anchor = "\t\t<div className=\"flex h-full min-h-0 flex-col\">\n\t\t\t<div ref={topHeaderRef}";
  page = page.replace(anchor, "\t\t<div className=\"flex h-full min-h-0 flex-col\">\n\t\t\t{(config.folder === \"inbox\" || config.folder === \"promotions\") && !config.folderId && !config.labelId && <PostFocusedTabs active={config.folder === \"inbox\" ? \"focused\" : \"other\"} enabled={postShortcuts.shortcutsEnabled} />}\n\t\t\t<div ref={topHeaderRef}");
  page = page.replace("\tconst title = config.titleKey ? t(config.titleKey) : config.title;\n", "\tconst title = config.titleKey ? t(config.titleKey) : config.title;\n\tconst postShortcuts = usePostShortcuts();\n");
  writeFileSync(join(email, "src/system/components/messages/message-folder-page.tsx"), page);
  edit(join(email, "src/system/components/message-actions/message-actions.tsx"), [
    ["export function MessageActions({", 'import { usePostOutlookMessageKeys } from "../messages/post-outlook";\n\n', "before"],
    ["\tuseHotkeys(shortcuts, { enabled: shortcutsEnabled });\n", '\tusePostOutlookMessageKeys(shortcutsEnabled, {\n\t\treply: () => void handleReply("reply"),\n\t\treplyAll: () => { if (postReply.canReplyAll) void handleReply("replyAll"); },\n\t\tforward: () => { if (postReply.canForward) void postReply.handleForward(); },\n\t\tread: () => void runAction("read"),\n\t\tunread: () => void runAction("unread"),\n\t\ttrash: () => { if (status !== "trash") void runAction("trash"); },\n\t});\n', "after"],
    ["\tconst { handleReply, pending: replyPending, error: replyError } = useReplyActions({", "\tconst { handleReply, pending: replyPending, error: replyError, ...postReply } = useReplyActions({", "replace"],
  ]);
}
console.log("post catch-up patch (" + mode + "): OK");
