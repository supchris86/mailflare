# Post

**Post** is a native Android email app for **Mailflare and any JMAP mail server**, in Material 3 Expressive, ready for Google Play. It's the app for this stack's mail: new mail arrives instantly, with no Google services needed.

![Feature graphic](store/feature-graphic-1024x500.png)

| Inbox | Conversation | Reply | Notifications | Dark |
| --- | --- | --- | --- | --- |
| ![](store/screenshots/1-inbox.png) | ![](store/screenshots/2-conversation.png) | ![](store/screenshots/3-reply.png) | ![](store/screenshots/8-notifications.png) | ![](store/screenshots/7-inbox-dark.png) |

## Where it comes from

- **Data layer: [Ltt.rs](https://codeberg.org/iNPUTmice/lttrs-android)** by Daniel Gultsch (Apache 2.0, see `LICENSE-Lttrs`). Its Room database, offline-first actions, sync workers, JMAP push and the `jmap-mua` library are kept in `app/src/main/java/rs/ltt/android`, with small changes marked "Mailflare" or "Post".
- **Screens: new, in Jetpack Compose** (`app/src/main/java/com/williamsfyi/post`).
- **Notifications modelled on [Sterna Mail](https://codeberg.org/emon/sterna-mail)** (GPL-3.0): an always-open JMAP EventSource in a `specialUse` foreground service, one notification per conversation, chosen quick actions with inline reply, quiet hours, a channel per account. The design is Sterna's; the code is Post's own.
- **Features modelled on [Twake Mail](https://github.com/linagora/tmail-flutter)** (LINAGORA): signatures per address, vacation responder, folder management, safe HTML with images on request.

## Features

| Area | What it does |
| --- | --- |
| Sign-in | Email and password. A Mailflare server is detected by its `/api/auth/device` endpoint (probed with no credentials); the 2-step code is asked for when the account has one, and the app gets a **device key** (Settings → Devices in Mailflare, revocable) instead of keeping the password. Any other server: JMAP autodiscovery with the password, an API token for servers that only take Bearer tokens (Fastmail), or a server address typed in. |
| New mail | **Instant** per account: a JMAP EventSource connection kept open by a foreground service (`InstantMailService`), so new mail is announced as soon as the server sees it. It reconnects with backoff, immediately when the network comes back, catches up after any gap, and restarts after a reboot or update. Servers that confirm a JMAP push subscription push instead (UnifiedPush or Google's push channel), with no open connection. **Battery saver** per account: a check every 15 minutes. Every account also keeps the 15-minute check as a safety net. |
| Notifications | One per conversation (the newest message, with a count), grouped per account, a channel per account (its own sound), **up to three quick actions** chosen from Reply (typed in the notification), Archive, Delete and Mark read, **quiet hours** (mail still shows, silently), and a notifications switch per account |
| Inbox | Gmail-style rows, unread in bold, stars, pull to refresh, Compose button that shrinks on scroll |
| Swipes | Right: Archive, left: Delete by default, each with Undo; choose Archive, Delete, Mark read, Star or None for each side |
| Selection | Long-press to select; Archive, Delete, Mark read/unread, Star, Move to |
| Drawer, search | Accounts (switch, add), folders with unread counts, Starred, Settings; search with recent searches |
| Conversation | Messages as cards, unread ones open; HTML in a locked-down view (no scripts, files or forms; links open in the browser; web images hidden until **Show** or **Always** for that sender); attachments; floating toolbar for Reply, Reply all, Forward |
| Compose | From (any of your addresses), To with contact suggestions, Cc, attachments, quoted replies, Forward with attachments, drafts saved on close, **Undo send** |
| Settings | Theme, dynamic colour, swipe actions, web images, Undo send delay, Notifications, signatures, vacation responder, folders, **App lock** (fingerprint, face or screen lock to open Post, after a chosen time away), **Start when the phone starts** (on by default; off keeps Post closed after a restart until it's opened), sign out (revokes the Mailflare device key) |
| Other | Several accounts, offline reading and queued changes, `mailto:` links, Share → Post |

### Notes for Mailflare servers

- **Instant mail works with Mailflare as it is:** Mailflare's JMAP offers an EventSource, which is what Post keeps open. Android shows a quiet "Instant mail is on" notification for the connection; it can be hidden under Notifications → Sounds and channels.
- **`APP_URL`:** without `APP_URL` set, Mailflare behind a reverse proxy announces its JMAP addresses as `https://0.0.0.0:3000/…`. Post corrects this for itself (requests stay on the server you signed in to, and credentials never go anywhere else; see `SameServerAuthentication`), but other JMAP clients can't. Setting `APP_URL=https://mail.williamsfyi.com` in Mailflare's environment fixes it for all of them.
- Mailflare allows one folder per message, so **Move to** replaces the folder in a single change.

## Post Calendar (`calendar/`) and Post Contacts (`contacts/`)

Two more apps in this Gradle project keep Mailflare's calendar and contacts on the phone, so Post itself stays an email client: **Post Calendar** (`:calendar`, `com.post.calendar`) and **Post Contacts** (`:contacts`, `com.post.contacts`), sharing `:davsync` (the CalDAV/CardDAV client, the iCalendar/vCard line format, the Android account and sync adapter, the Worker's wake-ups and the setup screen). Each adds an Android account named by the email address (Settings → Accounts → Post Calendar / Post Contacts) with one sync adapter, signing in with a Mailflare app password ("Calendar and contacts" on; one password can serve both). Calendar apps and the **Pebble app** (Settings → Calendar → Calendars) list the calendar under that address, with each calendar's colour; the Contacts app shows the contacts.

- **Both ways:** changes made on the phone go up at once, with ETags so an edit made elsewhere in the meantime wins; the server's come down by sync-token (a full listing when the token is forgotten). Edits are made to the server's own copy of each event and card (`dav/RawStore`), so what Post Calendar doesn't show (attachments, video-call links, other alarms, a contact's photo) is kept.
- **Instant:** a Firebase wake-up from the Worker when the calendar or contacts change in Mailflare; Android also syncs every 30 minutes. Each app needs its own Android app (`com.post.calendar`, `com.post.contacts`) in Post's Firebase project.
- **Viewing and editing:** Open Calendar and Open Contacts open Mailflare's web apps.
- Needs Mailflare 0.5.8 or later with **Admin → General → Calendar and contacts sync** on. It finds the calendar from the server address (`/.well-known/caldav` → `/dav/`), so they work with other CalDAV/CardDAV servers too (without the instant wake-ups).

## Building

Needs JDK 17+ and the Android SDK with platform `android-37.2` and build-tools 37.0.0.

```sh
cd android
./gradlew :app:assembleDebug          # app/build/outputs/apk/debug/app-debug.apk
./gradlew :app:testDebugUnitTest      # tests, and screenshots in app/build/store-screenshots
./gradlew :app:bundleRelease          # app/build/outputs/bundle/release/app-release.aab (for Play)
```

Versions: Android Gradle Plugin 9.5.3, Gradle 9.9.4, Kotlin 2.5.0, Compose BOM 2026.12.00, Material 3 1.5.0. `minSdk` 26 (Android 8), `targetSdk` 37 (Android 17). Application id `com.post.email` (debug builds add `.debug`).

### Tests

- `MailflareAuthTest`: detection, password sign-in, 2-step codes, wrong password, https-only addresses, against Mailflare's documented answers.
- `SameServerAuthenticationTest`: the `0.0.0.0:3000` fix, and that public and home-network servers are left alone.
- `QuietHoursTest`: quiet-hour windows, including ones past midnight.
- `EndToEndTest`: signs in to Ltt.rs's mock JMAP server filled with a made-up inbox (`DemoMailServer`), syncs, then draws the screens (the store screenshots). It also delivers new mail and checks the notifications: two new replies in one conversation make one notification with the newest message and a count, another conversation gets its own, and the quick actions chosen in Settings appear in order with Reply taking typed text.

GitHub Actions (`.github/workflows/android.yml`) runs the tests and builds the bundle on every change under `android/`.

## Releasing on Google Play

1. **Make an upload key** (once, keep it safe; Google Play App Signing holds the real signing key):
   `keytool -genkeypair -v -keystore post-upload.jks -keyalg RSA -keysize 4096 -validity 10000 -alias upload`
2. **Sign locally:** copy `keystore.properties.example` to `keystore.properties` (git-ignored) and fill it in, then `./gradlew :app:bundleRelease`.
   **Or sign on GitHub:** add the secrets `ANDROID_UPLOAD_KEYSTORE_BASE64` (`base64 -w0 post-upload.jks`), `ANDROID_UPLOAD_KEYSTORE_PASSWORD`, `ANDROID_UPLOAD_KEY_ALIAS`, `ANDROID_UPLOAD_KEY_PASSWORD`; the workflow's artifact is then signed.
3. In Play Console: create the app, upload the `.aab` to Internal testing first, and fill in the listing from `store/listing.md` (text, graphics, Data safety, content rating, and the **foreground service declaration** for instant mail). Privacy policy: `PRIVACY.md`.
4. Raise `versionCode` in `app/build.gradle.kts` for every upload.

## Licences

The app is GPL-3.0 like the rest of this repository. It includes Ltt.rs code under Apache 2.0 (`LICENSE-Lttrs`), which is compatible with GPL-3.0.
