# Post for Windows

A native Windows client for Mailflare, in Post's Geist design. It's a Tauri app (Rust core, system
WebView2) built from [CZL Mail](https://github.com/woodchen-ink/czlmail) by woodchen-ink, which is
licensed under the **GNU AGPL-3.0**; this folder keeps that license (see `LICENSE`).

## What Post adds to CZL Mail

- **Sign in with Mailflare** (single sign-on): opens Mailflare's approval page in the browser; if you're
  signed in there already it's one Continue. That one approval signs in mail (device key), Tasks & Notes
  (Drive session) and every plugin (a one-time web ticket sets their cookie). Needs the server patch in
  `vps/patches/sso`.
- **Mailflare sign-in with password**: email and password, then the 2-factor code. Mailflare hands back a device key,
  kept in the Windows credential store and sent as a Bearer token. It shows up (and can be revoked) under
  Settings → Devices in Mailflare, and signing out of Post revokes it. The password is never stored.
  Other JMAP servers still work through "Use another JMAP server" (app password or OAuth).
- **Post's look**: Geist typeface, Post's blue (#155DFC) and Mailflare's light and dark palettes, the
  Post envelope icon, English by default.
- **Mailflare's plugins in the left rail** (Calendar, Contacts, Drive, Clock, Calls, Booking, All apps), opened
  inside Post as native WebView2 views over the main area (Mailflare's pages can't be framed). They share Post's
  browser profile, so signing in to Mailflare once is enough.
- **Tasks & Notes, natively** (replacing CZL Mail's To-do and Notes on Mailflare): the same
  `Tasks & Notes/Notes.json` and `Reminders.json` in Mailflare Drive as the web app, Post Calendar and the Pebble
  app, with labels, pins, family space, lists, due dates and repeats, merged the same way and kept offline. Drive
  takes a signed-in Mailflare session, so Tasks & Notes asks for the password (and code) once every 30 days.
- Its own data folder (`post-windows`), install folder (`%LOCALAPPDATA%\Mailflare\Post`) and file
  associations, so it can sit next to CZL Mail.
- **Inbox cleanup like Outlook**: Sweep (move everything from one sender in a folder, keep only the newest, or what's older
  than 10 days), Quick Steps (one click runs several actions; make your own), and Undo send (Settings → before sending).
- **More Outlook features**: Ignore conversation (later replies go to Deleted), @mentions in the body (adds the person
  to To), mail merge when sending separately ({{name}}, {{first_name}}, {{email}}), and the reading pane on the right or
  at the bottom.
- **Calendar and everyday Outlook features**: Find a time (free slots on your calendars), RSVP tracking with Email
  guests and Remind those who haven't replied, Focus time (pauses mail notifications while it's on), meeting notes in
  Tasks & Notes, dictation (Windows voice typing), and an Outbox for emails sent while offline.
- **Updates** come from this repo's releases tagged `post-windows-v<version>`.

Everything else is CZL Mail's: local SQLite cache with JMAP push, conversations, rich compose, search,
calendar, contacts, files and notes where the server offers them, notifications from the tray, MCP
server and AI tools.

## Building

GitHub Actions builds it (`.github/workflows/post-windows.yml`) on every push to `windows/` and puts
`post-windows-amd64-installer.exe` on a draft release. Publish the draft to ship it to everyone.

Locally on Windows: Rust (the toolchain in `rust-toolchain.toml`), Node 22 and pnpm, then
`./build.ps1 v0.1.0`. The installer lands in `build\bin`.

Bump `VERSION` for each release.
