# Post for Android

**Post** is a next-generation, open-source (GPL-3.0) Material 3 Expressive email client for Android built for **Mailflare, any JMAP server, and standard IMAP/SMTP providers**—combining instant, zero-Google push delivery with modern inbox intelligence, full PGP/Autocrypt encryption, and seamless desktop and smartwatch continuity.

![Feature graphic](store/feature-graphic-1024x500.png)

## Why Post Stands Out

Most mobile JMAP clients force you to choose between modern protocol speed and everyday productivity features, or lock you into a single phone app. Post gives you the complete package out of the box:

| Capability | Post for Android | Typical JMAP / IMAP Clients |
| :--- | :--- | :--- |
| **Protocols** | **Full JMAP + IMAP/SMTP** in one unified offline inbox | JMAP-only or basic IMAP |
| **Inbox Intelligence** | **Focused Inbox**, smart conversation threading, snooze, and bulk triage | Flat chronological lists only |
| **End-to-End Encryption** | **OpenKeychain + automatic Autocrypt** key exchange | Manual OpenKeychain only (or none) |
| **Instant Push (No Google)** | Persistent **JMAP EventSource & IMAP IDLE** foreground service + UnifiedPush/FCM | Polling or FCM-dependent push |
| **Cross-Device Continuity** | Native sync with **Post for Windows, macOS, and Pebble** | Android-only silo |
| **Server & Auth Security** | Revocable **2FA device keys** (`/api/auth/device`), API tokens, and auto reverse-proxy URL repair | Raw passwords stored on device |
| **Ecosystem Integration** | Companion **Post Calendar 2.0**, **Post Contacts**, and **Post Clock** sync apps | Email-only |

## Core Features

- **Universal Account Sign-In:** Automatically detects Mailflare hosts via `/api/auth/device` to handle 2FA prompts and issue revocable device keys instead of storing passwords. Also supports standard JMAP autodiscovery (`/.well-known/jmap`), Bearer API tokens, and manual IMAP/SMTP setup with provider presets.
- **Zero-Latency Delivery:** Maintains an always-open JMAP EventSource or IMAP IDLE stream per account with exponential backoff, instant network-recovery reconnection, reboot persistence, UnifiedPush/FCM compatibility, and a 15-minute battery-saver mode.
- **Focused & Unified Inbox:** Separates high-priority mail in a **Focused Inbox** alongside an offline unified view, threaded conversations, nested folder trees, snooze, customizable swipe gestures, and multi-select bulk actions.
- **Built-in PGP & Autocrypt:** Integrates **OpenKeychain** alongside **Autocrypt** header processing for automatic key discovery, signing, and end-to-end encryption right inside the compose and thread views.
- **Actionable Notifications:** Groups alerts by conversation with per-account channels, quiet hours, and up to three configurable quick actions including inline reply.
- **Compose & Privacy Hardening:** Blocks remote tracking pixels by default (with per-sender exceptions), sandboxes HTML content, supports multiple sender identities and signatures, undo send, scheduled delivery, server-side vacation responders, and biometric or PIN app lock.

## Architecture & Roots

- **Sync & Storage:** Powered by an offline-first Room database and JMAP/IMAP sync workers adapted from Ltt.rs (`app/src/main/java/rs/ltt/android`).
- **Interface:** Built in Jetpack Compose (`app/src/main/java/com/williamsfyi/post`) using Material 3 Expressive components.
- **Push Engine:** Uses a dedicated foreground service for JMAP EventSource and IMAP IDLE connections so messages arrive immediately without relying on Google Play Services.

## Mailflare Server Notes

- **Reverse Proxy Host Fix:** If `APP_URL` is unset behind a reverse proxy, Mailflare may advertise local `0.0.0.0:3000` JMAP endpoints. Post automatically rewrites these to your signed-in origin while keeping credentials strictly bound to that host. Setting `APP_URL=https://williamsfyi.com` on the server resolves this for all JMAP clients.
- **Folder Behavior:** Because Mailflare assigns one mailbox per message, moving an email replaces its existing folder in a single operation.

## Companion Android Apps

To keep Post fast and focused on email, calendar, contacts, and alarms live in dedicated companion modules:

- **Post Calendar & Contacts (`:calendar`, `:contacts`, `:davsync`):** Two-way CalDAV and CardDAV sync adapters that register under Android system accounts using a Mailflare app password, exposing events and contacts to native system apps and the Pebble watch app. (**Post Calendar 2.0** is maintained in `supchris86/post-calendar`.)
- **Post Clock:** A native alarm and timer app backed by Mailflare's `ClockStore` so rings and dismissals stay synchronized across Android, web, and Pebble.

## Building & Testing

Requires JDK 17+ and the Android SDK (`targetSdk 37`, `minSdk 26`).

cd android
./gradlew :app:assembleDebug       # Builds debug APK
./gradlew :app:testDebugUnitTest   # Runs unit & end-to-end UI tests
./gradlew :app:bundleRelease     # Builds signed Play Store .aab
Use code with caution.

Key Test Suites

• MailflareAuthTest: Validates server detection, 2FA device-key flows, and HTTPS enforcement.
• SameServerAuthenticationTest: Verifies local 0.0.0.0:3000 endpoint rewriting and host isolation.
• QuietHoursTest: Tests overnight notification suppression windows.
• EndToEndTest: Exercises offline sync, conversation notification grouping, inline reply actions, and screenshot generation against a mock JMAP server.

Google Play Release

1. Generate a 4096-bit RSA upload key once with keytool and keep it backed up offline.
2. Copy keystore.properties.example to keystore.properties (git-ignored) for local builds, or configure the ANDROID_UPLOAD_KEYSTORE_* secrets in GitHub Actions to sign release bundles automatically.
3. Increment versionCode in app/build.gradle.kts, upload the .aab to Internal Testing in Play Console, and include the foreground-service declaration for instant mail delivery along with the privacy policy (PRIVACY.md).

License

Licensed under the GNU GPL-3.0. Adapted Ltt.rs components remain under the Apache 2.0 license (LICENSE-Lttrs).

---

### 2. Updated Root `README.md` (Highlighting Cross-Platform & Suite Superiority)

```markdown
# Mailflare Stack & Post Clients

A complete, self-hosted communications and productivity suite built on Mailflare, Cloudflare Workers, and **Post**—a unified family of native clients spanning **Android, Windows, macOS, and Pebble**.

Unlike standalone mobile-only JMAP apps, **Post** delivers full **JMAP + IMAP/SMTP** compatibility, **Focused Inbox**, **OpenKeychain + Autocrypt** encryption, and Outlook-grade desktop workflows synchronized in real time across every device you own.

## Design Principles

- **Complete Cross-Platform Continuity:** Read, triage, encrypt, and reply on Android, Windows, macOS, or a Pebble watch with instant JMAP sync and shared revocable 2FA device keys.
- **Native Experience:** Every web plugin and native client shares the same design language, authentication flow, and 2FA protections without third-party login gates.
- **Zero-Trust Security:** Endpoints reject unauthenticated or unsigned requests by default. Review `SECURITY.md` for key generation and setup requirements before deployment.

## Repository Structure

- `android/`: **Post for Android**—Material 3 Expressive client with JMAP + IMAP/SMTP, Focused Inbox, OpenKeychain & Autocrypt PGP, persistent EventSource/IDLE push, and companion CalDAV/CardDAV sync modules (`calendar/`, `contacts/`, `davsync/`).
- `windows/` & `mac/`: **Post for Windows & macOS**—native Tauri desktop clients (Rust core + system WebView) with offline SQLite caching, SSO, embedded workspace plugins, and Outlook-style power tools.
- `pebble/`: **Post, Tasks & Notes, and Clock for Pebble**—wrist-native apps synchronized directly with the backend and phone apps.
- `worker/`: Cloudflare Worker handling inbound email routing, signed notification actions, PWA enhancements, Durable Object state, and web plugins (**Packages**, **Tasks & Notes**, **Clock**, and **Contacts**).
- `messages/`: Bridge integration connecting Google Messages (SMS/RCS) into the web and native clients.
- `vps/` & `tools/`: Reverse-proxy and push-broker templates (Caddy, ntfy), pre-commit secret scanners, and key-generation scripts.

## Native & Wearable Clients (Post Suite)

- **Post for Android (`android/`):** Outperforms traditional mobile JMAP clients by combining full **JMAP + IMAP/SMTP** support, **Focused Inbox**, **OpenKeychain + Autocrypt** encryption, and zero-Google **EventSource / IMAP IDLE** instant push with revocable Mailflare device keys and companion sync apps (**Post Calendar 2.0**, **Post Contacts**, **Post Clock**).
- **Post for Windows & macOS (`windows/`, `mac/`):** Native Tauri desktop apps bringing true desktop power features to JMAP/Mailflare—including **Sweep**, **Quick Steps**, **Ignore Conversation**, `@mentions`, **mail merge**, **Find a Time**, **RSVP tracking**, **Focus Time**, **MCP/AI tool integration**, and embedded workspace views.
- **Post on Pebble (`pebble/post/`):** Full JMAP inbox on your wrist with voice/quick replies, archive, delete, star, and emoji reactions synced instantly across all clients.

## Web Apps & Plugins

All web tools run under the main Mailflare domain and share a unified session:

- **Inbox (`/inbox`), Calendar (`/calendar`), Drive (`/drive`), Contacts (`/contacts`):** Core workspace plugins, with Contacts extended for unlimited directory browsing, custom groups, duplicate merging, vCard import/export, and automatic inbound-sender filtering.
- **Packages (`/packages`):** Automatically parses shipping confirmations and tracking numbers from incoming mail (`packages-detect.js`) to provide live delivery tracking inside the workspace.
- **Tasks & Notes (`/tasks-notes`):** Installable PWA backed by JSON files in Drive with item-level conflict merging, shared family lists, recurring reminders, and calendar scheduling.
- **Clock (`/clock`):** Server-backed world clock, alarms, bedtime schedules, stopwatch, and timers powered by a Cloudflare Durable Object (`ClockStore`) that wakes on schedule to ring across browsers, phones, and Pebble watches.
- **Messages (`/messages`):** Web interface for SMS, RCS, group chats, and reactions synced via a self-hosted bridge.

## Architecture & Mail Flow

1. **Inbound Relay:** Cloudflare Email Routing passes incoming messages to the Worker's email handler, which validates size limits, signs the payload with HMAC-SHA256, offloads large attachments, and posts to the Mailflare inbound endpoint.
2. **Resilient Queuing:** If the upstream mail server is unreachable, the Worker buffers incoming mail in KV storage for up to 30 days and retries automatically via a scheduled cron job, optionally forwarding urgent copies to a verified backup address.
3. **Notification Sync:** New messages trigger Web Push alerts in the browser and high-priority fallback alerts via ntfy with signed, expiring action buttons (Archive, Delete, Mark Read). Reading or moving a message clears stale notifications across devices automatically.

## Configuration & Deployment

1. **Secrets & Variables:** Store non-sensitive hostnames and bindings in `wrangler.toml`, and keep mailbox mappings, API tokens, and signing keys in Cloudflare Worker secrets (or `PRIVATE_VARS` for CI deployments). Never commit credentials to the repository; enable the pre-commit hook via `git config core.hooksPath .githooks`.
2. **Build & Deploy:** Embed web assets using `node tools/build-tasks-notes.mjs`, then de
