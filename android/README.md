# Mailflare for Android

A native email app for **Mailflare and any JMAP mail server**, in Material 3 Expressive, ready for Google Play.

![Feature graphic](store/feature-graphic-1024x500.png)

| Inbox | Conversation | Reply | Folders | Dark |
| --- | --- | --- | --- | --- |
| ![](store/screenshots/1-inbox.png) | ![](store/screenshots/2-conversation.png) | ![](store/screenshots/3-reply.png) | ![](store/screenshots/4-folders.png) | ![](store/screenshots/7-inbox-dark.png) |

## Where it comes from

- **Data layer: [Ltt.rs](https://codeberg.org/iNPUTmice/lttrs-android)** by Daniel Gultsch (Apache 2.0, see `LICENSE-Lttrs`). Its Room database, offline-first actions, sync workers, JMAP push (Google push channel and UnifiedPush), notifications and the `jmap-mua` library are kept in `app/src/main/java/rs/ltt/android`, with small changes marked "Mailflare".
- **Screens: new, in Jetpack Compose** (`app/src/main/java/com/williamsfyi/mailflare`). Ltt.rs's old XML screens were removed.
- **Features modelled on [Twake Mail](https://github.com/linagora/tmail-flutter)** (LINAGORA): signatures per address, vacation responder, folder management, safe HTML with images on request, mailto and sharing. No Twake Mail code is used.

## Features

| Area | What it does |
| --- | --- |
| Sign-in | Email and password. A Mailflare server is detected by its `/api/auth/device` endpoint (probed with no credentials); the 2-step code is asked for when the account has one, and the app gets a **device key** (Settings → Devices in Mailflare, revocable) instead of keeping the password. Any other server: JMAP autodiscovery with the password, an API token for servers that only take Bearer tokens (Fastmail), or a server address typed in. |
| Inbox | Gmail-style rows (avatar, senders with count, date, subject, preview, star), unread in bold, pull to refresh with the expressive loading indicator, Compose button that shrinks on scroll |
| Swipes | Right: Archive, left: Delete by default, each with Undo; choose Archive, Delete, Mark read, Star or None for each side |
| Selection | Long-press to select; Archive, Delete, Mark read/unread, Star, Move to |
| Drawer | Accounts (switch, add), folders with unread counts, Starred, Settings |
| Search | Search pill, recent searches |
| Conversation | Messages as cards, unread ones open; HTML in a locked-down view (no scripts, files or forms; links open in the browser; inline images from the server; web images hidden until **Show** or **Always** for that sender); attachments open in other apps; expressive floating toolbar for Reply, Reply all, Forward |
| Compose | From (any of your addresses), To with contact suggestions, Cc, subject, body, attachments, quoted replies, Forward with attachments, drafts saved on close, **Undo send** (5 s by default, up to 30 s or off) |
| Notifications | Per account, with **Archive**, **Delete** and **Mark read** buttons |
| Settings | Theme (system/light/dark), dynamic colour, swipe actions, web images (ask/always/never), Undo send delay, notifications, signatures, vacation responder, folders, sign out (revokes the Mailflare device key) |
| Other | Several accounts, offline reading and queued changes, `mailto:` links, Share → Mailflare |

### Notes for Mailflare servers

- **Instant push:** Mailflare's push goes to browsers (Web Push) and iPhones (APNs), not to an Android app's key, and it has no JMAP push. While the app is open it follows changes live (JMAP event source); in the background it checks every 15 minutes. Mailflare's existing Chrome and ntfy alerts keep arriving as before. Servers with JMAP push (Stalwart, Fastmail, Cyrus) get instant notifications.
- **`APP_URL`:** without `APP_URL` set, Mailflare behind a reverse proxy announces its JMAP addresses as `https://0.0.0.0:3000/…`. The app corrects this for itself (requests stay on the server you signed in to, and credentials never go anywhere else; see `SameServerAuthentication`), but other JMAP clients can't. Setting `APP_URL=https://mail.williamsfyi.com` in Mailflare's environment fixes it for all of them.
- Mailflare allows one folder per message, so **Move to** replaces the folder in a single change.

## Building

Needs JDK 17+ and the Android SDK with platform `android-37.2` and build-tools 37.0.0.

```sh
cd android
./gradlew :app:assembleDebug          # app/build/outputs/apk/debug/app-debug.apk
./gradlew :app:testDebugUnitTest      # tests, and screenshots in app/build/store-screenshots
./gradlew :app:bundleRelease          # app/build/outputs/bundle/release/app-release.aab (for Play)
```

Versions: Android Gradle Plugin 9.5.3, Gradle 9.9.4, Kotlin 2.5.0, Compose BOM 2026.12.00, Material 3 1.5.0. `minSdk` 26 (Android 8), `targetSdk` 37 (Android 17). Application id `com.williamsfyi.mailflare` (debug builds add `.debug`).

### Tests

- `MailflareAuthTest`: detection, password sign-in, 2-step codes, wrong password, https-only addresses, against Mailflare's documented answers.
- `SameServerAuthenticationTest`: the `0.0.0.0:3000` fix, and that public and home-network servers are left alone.
- `EndToEndTest`: signs in to Ltt.rs's mock JMAP server filled with a made-up inbox (`DemoMailServer`), syncs through Ltt.rs, then draws the inbox, conversation, reply, drawer, settings, sign-in and dark theme with Robolectric. Also checks HTML bodies and signatures over JMAP. The pictures are the store screenshots.

GitHub Actions (`.github/workflows/android.yml`) runs the tests and builds the bundle on every change under `android/`.

## Releasing on Google Play

1. **Make an upload key** (once, keep it safe; Google Play App Signing holds the real signing key):
   `keytool -genkeypair -v -keystore mailflare-upload.jks -keyalg RSA -keysize 4096 -validity 10000 -alias upload`
2. **Sign locally:** copy `keystore.properties.example` to `keystore.properties` (git-ignored) and fill it in, then `./gradlew :app:bundleRelease`.
   **Or sign on GitHub:** add the secrets `ANDROID_UPLOAD_KEYSTORE_BASE64` (`base64 -w0 mailflare-upload.jks`), `ANDROID_UPLOAD_KEYSTORE_PASSWORD`, `ANDROID_UPLOAD_KEY_ALIAS`, `ANDROID_UPLOAD_KEY_PASSWORD`; the workflow's artifact is then signed.
3. In Play Console: create the app, upload the `.aab` to Internal testing first, and fill in the listing from `store/listing.md` (text, graphics, Data safety, content rating). Privacy policy: `PRIVACY.md`.
4. Raise `versionCode` in `app/build.gradle.kts` for every upload.

## Licences

The app is GPL-3.0 like the rest of this repository. It includes Ltt.rs code under Apache 2.0 (`LICENSE-Lttrs`), which is compatible with GPL-3.0.
