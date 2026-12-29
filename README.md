# Mailflare Stack

A self-hosted personal and family communications suite built on Mailflare, Cloudflare Workers, and native clients across desktop, mobile, and wearable platforms.

## Design Principles

- **Native Experience:** Every web plugin and client shares the core design language, authentication flow, and 2FA protections without third-party login gates.
- **Zero-Trust Security:** Endpoints reject unauthenticated or unsigned requests by default. Review `SECURITY.md` for key generation and setup requirements before deployment.

## Repository Structure

- `worker/`: Cloudflare Worker handling inbound email routing, signed notification actions, PWA enhancements, Durable Object state, and web plugins (including **Packages**, **Tasks & Notes**, **Clock**, and **Contacts** enhancements).
- `android/`: **Post** for Android (Material 3 Expressive client supporting JMAP and IMAP/SMTP) alongside companion CalDAV/CardDAV sync modules (`calendar/`, `contacts/`, `davsync/`).
- `windows/` & `mac/`: **Post** desktop clients built with Tauri (Rust backend + native WebView) featuring Outlook-style productivity workflows and embedded workspace views.
- `pebble/`: Watch applications (`post/`, `tasks-notes/`, `clock/`) synchronized directly with the backend and phone apps.
- `messages/`: Bridge integration connecting Google Messages (SMS/RCS) into the web and native clients.
- `vps/` & `tools/`: Reverse-proxy and push-broker templates (Caddy, ntfy), pre-commit secret scanners, and key-generation scripts.

## Architecture & Mail Flow

1. **Inbound Relay:** Cloudflare Email Routing passes incoming messages to the Worker's email handler, which validates size limits, signs the payload with HMAC-SHA256, offloads large attachments, and posts to the Mailflare inbound endpoint.
2. **Resilient Queuing:** If the upstream mail server is unreachable, the Worker buffers incoming mail in KV storage for up to 30 days and retries automatically via a scheduled cron job, optionally forwarding urgent copies to a verified backup address.
3. **Notification Sync:** New messages trigger Web Push alerts in the browser and high-priority fallback alerts via ntfy with signed, expiring action buttons (Archive, Delete, Mark Read). Reading or moving a message clears stale notifications across devices automatically.

## Web Apps & Plugins

All web tools run under the main Mailflare domain and share a unified session:

- **Inbox (`/inbox`), Calendar (`/calendar`), Drive (`/drive`), Contacts (`/contacts`):** Core workspace plugins, with Contacts extended to support unlimited directory browsing, custom groups, contact merging, vCard import/export, and automatic inbound-sender filtering.
- **Packages (`/packages`):** Automatically parses shipping confirmations and tracking numbers from incoming mail (`packages-detect.js`) to provide live delivery status updates inside the workspace.
- **Tasks & Notes (`/tasks-notes`):** Installable PWA backed by JSON files in Drive with item-level conflict merging, shared family lists, recurring reminders, and calendar scheduling.
- **Clock (`/clock`):** Server-backed world clock, alarms, bedtime schedules, stopwatch, and timers powered by a Cloudflare Durable Object (`ClockStore`) that wakes on schedule to ring across browsers, phones, and Pebble watches.
- **Messages (`/messages`):** Web interface for SMS, RCS, group chats, and reactions synced via a self-hosted bridge.

## Native & Wearable Clients

- **Post for Android (`android/`):** Native Jetpack Compose client supporting both **JMAP** and **IMAP/SMTP**, a **Focused Inbox**, **OpenKeychain** and **Autocrypt** PGP encryption, persistent foreground push listeners, inline notification replies, and revocable device keys. Companion apps (`Post Calendar 2.0`, `Post Contacts`, and `Post Clock`) provide two-way system sync and instant push wake-ups.
- **Post for Windows & macOS (`windows/`, `mac/`):** Native Tauri desktop apps offering single sign-on, offline SQLite caching, embedded workspace plugins, and desktop power tools including Sweep, Quick Steps, Ignore Conversation, mail merge, RSVP tracking, Focus Time, and MCP/AI tool integration.
- **Pebble Apps (`pebble/`):** Dedicated watch apps for reading and replying to email, managing tasks/notes by voice, controlling alarms/timers, and syncing timeline pins.

## Configuration & Deployment

1. **Secrets & Variables:** Store non-sensitive hostnames and bindings in `wrangler.toml`, and keep mailbox mappings, API tokens, and signing keys in Cloudflare Worker secrets (or `PRIVATE_VARS` for CI deployments). Never commit credentials to the repository; enable the pre-commit hook via `git config core.hooksPath .githooks`.
2. **Build & Deploy:** Embed web assets using `node tools/build-tasks-notes.mjs`, then deploy via `npx wrangler deploy` or trigger the GitHub Actions workflow (`.github/workflows/deploy-worker.yml`) to apply Durable Object migrations and updates.
