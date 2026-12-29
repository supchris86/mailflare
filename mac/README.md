# Post for Mac

A native Apple Silicon desktop mail and productivity client built with Tauri (Rust core and WKWebView) in the Geist design language, giving **Mailflare** and JMAP/IMAP users Outlook-grade workflows synchronized in real time with **Post for Android**, **Windows**, and **Pebble**.

Adapted from CZL Mail (licensed under the **GNU AGPL-3.0**; see `LICENSE`).

## Why Post for Mac Stands Out

Unlike mobile-only JMAP clients or webmail wrappers, Post for Mac pairs a fast local SQLite cache and real-time push with deep desktop automation and cross-device continuity:

- **Unified Ecosystem Continuity:** Shares revocable 2FA device keys, read/archive states, and offline Drive data seamlessly with **Post for Android** (including Focused Inbox, IMAP/SMTP, and OpenKeychain/Autocrypt), **Post for Windows**, and **Post on Pebble**.
- **One-Click Mailflare SSO & Revocable Security:** Signs you into mail, Drive-backed Tasks & Notes, and every workspace plugin in a single browser approval step (using `vps/patches/sso`), or via 2FA password login that stores a revocable Bearer device key in the macOS Keychain instead of raw passwords.
- **Full Protocol & Provider Support:** Connects natively to Mailflare as well as any third-party JMAP or standard mail server via app password or OAuth, keeping its own isolated application support and local cache directories.
- **Embedded Workspace Plugins:** Launches Calendar, Contacts, Drive, Clock, Calls, and Booking directly inside native web panes from the left rail while sharing a single authenticated session.
- **Offline Drive-Synced Tasks & Notes:** Replaces standalone local notes with your live `Tasks & Notes/Notes.json` and `Reminders.json` from Mailflare Drive, supporting shared family spaces, recurring schedules, labels, pins, and conflict-free merging across desktop, web, and Pebble.
- **Outlook-Grade Triage & Automation:**
  - **Sweep & Quick Steps:** Automatically clean up messages by sender or age, and chain multi-step actions into a single click.
  - **Conversation & Compose Power Tools:** Ignore noisy threads, use `@mentions` to auto-populate recipients, run personalized mail merges (`{{name}}`, `{{first_name}}`, `{{email}}`), undo sends, queue offline mail in an Outbox, dictate with macOS Dictation, and switch between right or bottom reading panes.
  - **Calendar & Focus Workflows:** Find free meeting slots across calendars, track RSVPs and remind non-responders, capture meeting notes directly into Tasks & Notes, and silence alerts with Focus Time.
- **AI & System Integration:** Includes a local SQLite cache with JMAP push, native macOS notifications, and built-in MCP server and AI tool support.

## Building & Releases

- **CI Builds:** GitHub Actions automatically compiles the Apple Silicon `.dmg` installer on pushes to `mac/` and attaches it to a draft release tagged `post-mac-v<version>`.
- **Local Builds:** On an Apple Silicon Mac, install the Rust toolchain specified in `rust-toolchain.toml`, Node 22, and `pnpm`, then run `./build-mac.sh v0.1.0` (incrementing `VERSION` per release) to generate the `.dmg` installer.
