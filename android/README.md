# Post for Android

**Post** is an open-source, Material 3 Expressive email client for Android built for **Mailflare, any JMAP server, and standard IMAP/SMTP providers**, delivering instant mail without requiring Google services.

![Feature graphic](store/feature-graphic-1024x500.png)

## Architecture & Roots

- **Sync & Storage:** Powered by an offline-first Room database and JMAP/IMAP sync workers adapted from Ltt.rs (`app/src/main/java/rs/ltt/android`).
- **Interface:** Built in Jetpack Compose (`app/src/main/java/com/williamsfyi/post`) using Material 3 Expressive components.
- **Push Engine:** Uses a persistent foreground service for JMAP EventSource and IMAP IDLE connections so messages arrive immediately without relying on third-party push brokers.

## Features

- **Account Sign-In:** Automatically detects Mailflare hosts via `/api/auth/device` to handle 2FA prompts and issue revocable device keys instead of storing passwords. Also supports standard JMAP discovery (`/.well-known/jmap`), Bearer API tokens, and manual IMAP/SMTP setup with common provider presets.
- **Real-Time Delivery:** Keeps an open JMAP EventSource or IMAP IDLE stream per account with exponential backoff, instant network-recovery reconnection, reboot persistence, UnifiedPush/FCM compatibility, and a 15-minute battery-saver option.
- **Focused & Unified Inbox:** Separates priority mail in a **Focused Inbox** alongside an offline unified view, threaded conversations, nested folder trees, snooze, customizable swipe gestures, and bulk actions.
- **PGP Encryption:** Integrates **OpenKeychain** and **Autocrypt** headers for seamless key discovery, signing, and end-to-end encryption in the compose and thread views.
- **Actionable Notifications:** Groups alerts by conversation with per-account channels, quiet hours, and up to three configurable quick actions including inline reply.
- **Compose & Privacy:** Blocks remote tracking images by default (with per-sender exceptions), sandboxes HTML content, supports multiple sender identities and signatures, undo send, scheduled delivery, server-side vacation responders, and biometric or PIN app lock.

## Mailflare Server Notes

- **Reverse Proxy Host Fix:** If `APP_URL` is unset behind a reverse proxy, Mailflare may advertise local `0.0.0.0:3000` JMAP endpoints. Post automatically rewrites these to your signed-in origin while keeping credentials strictly bound to that host. Setting `APP_URL=https://williamsfyi.com` on the server resolves this for all JMAP clients.
- **Folder Behavior:** Because Mailflare assigns one mailbox per message, moving an email replaces its existing folder in a single operation.

## Companion Android Apps

To keep Post focused purely on email, calendar, contacts, and alarms live in dedicated companion modules:

- **Post Calendar & Contacts (`:calendar`, `:contacts`, `:davsync`):** Two-way CalDAV and CardDAV sync adapters that register under Android system accounts using a Mailflare app password, exposing events and contacts to native system apps and the Pebble watch app. (Note: **Post Calendar 2.0** is maintained in `supchris86/post-calendar`.)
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
