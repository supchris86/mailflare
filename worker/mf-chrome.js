// The header pieces every Worker app shares, so Messages, Packages, Clock and Tasks & Notes look and work the same as
// Mailflare's own header: the search box, the apps menu (a grid of Post's picture icons, as in Mailflare's menu) and
// the account menu (photo, name, Settings, Sign out).
//
// The browser code is mf-chrome.txt, kept as text (the bundler would add helpers inside a function's own source);
// pages get it inlined (their CSP allows inline scripts only):
//   - Messages and Packages: messages.js / packages.js put MF_CHROME_SCRIPT where the page has <!--MF_CHROME-->.
//   - Clock and Tasks & Notes: tools/build-tasks-notes.mjs does the same when it embeds them into WORKER.js.
// Pages then use window.MFChrome: search({ placeholder, value, onInput }), apps(current), account(),
// appsPanel(current) (just the grid, for pages that draw their own button) and mount(header, { ... }).

import CODE from "./mf-chrome.txt";
export const MF_CHROME_SCRIPT = "<script>" + CODE + "</script>";
