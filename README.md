# Mailflare

Self-hosted family mail for williamsfyi.com, built on Mailflare and Cloudflare.
One Cloudflare Worker (`worker/WORKER.js`) relays inbound mail into Mailflare, sends ntfy push notifications
with action buttons, and wraps the mail.williamsfyi.com web app with mobile gestures.

**Guiding rule: stay Mailflare App centric.** Every change should look, feel and sign in like Mailflare itself:
Mailflare's design tokens and native behaviour (for example its swipe colours and labels), Mailflare's own login with its
2-factor, and no third-party login pages (such as the Cloudflare Access sign-in) in front of the app. Add features around
Mailflare, not instead of it.

**Security is deny by default.** Every route needs a verified identity or signature, and an unconfigured
route refuses requests. See [SECURITY.md](SECURITY.md) for the model and the one-time setup steps;
the Worker will not serve mail until they are done.

## What's in this repo

| Path | What it is |
| --- | --- |
| `worker/WORKER.js` | The Cloudflare Worker: inbound relay, ntfy push, PWA gestures, cross-device sync, Pebble pins |
| `worker/wrangler.toml.example` | Deploy config template: routes, cron, variable names (no secrets) |
| `worker/.dev.vars.example` | Local development variables template (throwaway values only) |
| `site/index.html`, `site/fonts/` | Landing page for williamsfyi.com in Mailflare's design, no scripts, self-hosted font |
| `vps/` | Caddy and ntfy config templates for the VPS |
| `pebble/tasks-notes/` | Tasks & Notes for Pebble: the watch app and its phone sync through Mailflare Drive |
| `pebble/clock/` | Clock for Pebble: the watch app and its phone sync with the person's ClockStore |
| `pebble/post/` | Post for Pebble: the inbox on the watch (read, archive, delete, star, read/unread, reply, reply all, emoji reactions) over JMAP |
| `android/` | **Post**, the Android email app: native JMAP client (Material 3 Expressive) for Mailflare and any JMAP server, with instant notifications like Sterna's; built on Ltt.rs; Play Store assets in `android/store/`. See `android/README.md` |
| `tools/` | Secret generator, Pebble token maker, pre-commit secret scanner |
| `SECURITY.md` | Security model, setup checklist, rotation |
| `docs/cloudflare-setup.md` | Record of the live Cloudflare setup, what is verified, quick tests, backups |

## How the stack fits together

```
Incoming mail ──► Cloudflare Email Routing ──► Worker (email) ──► Mailflare /api/inbound (signed)
                                                   │
                                                   └──► ntfy on VPS (deny-all, behind Caddy) ──► phone, desktop, Pebble
                                                                                                   │ signed button taps
Web app (PWA) ──► Worker on mail.williamsfyi.com (checks the Mailflare login) ──► Mailflare        ◄─────┘ actions.williamsfyi.com
Cron (every minute) ──► Worker (scheduled) ──► clears stale ntfy notifications
Mailflare webhook ──► actions.williamsfyi.com/mailflare-sync (SYNC_SECRET) ──► clears or deletes notifications
```

## Worker entry points

**`email`** refuses to run without its signing secret, rejects mail over 25 MiB, signs the raw message
(HMAC-SHA256, `v2` scheme), uploads messages over 4 MB to storage first, posts to Mailflare `/api/inbound`,
applies Mailflare's decision, and on `store` sends an ntfy push. The push's buttons carry a per-message
signature that expires after 30 days; the shared secret never leaves the Worker.

**`fetch`** routes:

| Route | Host | Method | Auth |
| --- | --- | --- | --- |
| `/load-more` | mail.williamsfyi.com | GET | Mailflare login (`ep_session`, checked with Mailflare); mailbox from the login |
| `/pwa-action` | mail.williamsfyi.com | POST | Mailflare login + same-origin check |
| `/sw.js` | mail.williamsfyi.com | GET | Mailflare's service worker with a patch in front: each push notification links to its email (tap or a watch's Open on Phone opens it) and gets Archive / Delete buttons |
| `/pwa-find` | mail.williamsfyi.com | GET | Mailflare login; tells the service worker which new inbox email a push notification is about |
| `/pwa-seen` | mail.williamsfyi.com | POST | Mailflare login; the service worker reports a new-mail notification reached Chrome, so its ntfy fallback isn't sent |

**Chrome first, ntfy as the fallback (mail).** For the people in `CHROME_FIRST`, a new email's ntfy notification is
held for 15 seconds by the `MailNotify` Durable Object (binding `MAIL_NOTIFY`). If any of their Chrome devices shows
the notification (or has Mailflare open on screen), the service worker reports it through `/pwa-seen` and the ntfy copy
is never sent; otherwise it goes out after the 15 seconds. Everyone else keeps instant ntfy notifications.
| anything else | mail.williamsfyi.com | any | Mailflare's login; Worker injects the gesture script |
| `/mail-action` | actions.williamsfyi.com | POST | Per-message signature |
| `/open` | actions.williamsfyi.com | GET | Per-message signature; fixed redirect |
| `/mailflare-sync` | actions.williamsfyi.com | POST | `SYNC_SECRET` |
| `/timeline-pins` | actions.williamsfyi.com | GET | Per-mailbox pins token |
| `/__app-login` | mail.williamsfyi.com | GET | Mailflare login; hands a sealed, 60-second sign-in to notes / clock |
| `/tasks-notes`, `/clock`, `/photos`, `/calendar`, `/drive`, `/contacts` | mail.williamsfyi.com | GET | 301 to the app's own host |
| everything | calendar. / drive. / contacts.williamsfyi.com | any | That app's Mailflare pages with the app's own login cookie; `/api/*` passed to Mailflare |
| everything | notes.williamsfyi.com | any | Tasks & Notes; `/api/*` passed to Mailflare with the app's own login cookie |
| everything | clock.williamsfyi.com | any | Clock (`/clock/api/*`); `/api/*` passed to Mailflare like notes |
| everything | photos.williamsfyi.com | any | Photos; `/api/*` (Drive) passed to Mailflare like notes |
| `/clock-action` | actions.williamsfyi.com | POST | Per-ring signature (Snooze / Stop buttons) |
| `/clock-api`, `/clock-api/pins` | actions.williamsfyi.com | GET, POST | Per-person clock token (from `PINS_SECRET`) |
| `/pebble/tasks`, `/pebble/clock`, `/pebble/post` | mail.williamsfyi.com | GET | Public sign-in pages for the Tasks & Notes, Clock and Post watch apps (Mailflare's own login and 2-step); the session (Post: a Mailflare device key) goes back only to the Pebble app. Post's page also edits the watch's quick replies |
| `/pebble/clock/api/state`, `/pebble/clock/api/action` | mail.williamsfyi.com | GET, PUT, POST | Clock for Pebble: `Authorization: Bearer` Mailflare session, checked with Mailflare's `/api/auth/me` |
| `/earth`, `/earth/connect`, `/earth/disconnect` | mail.williamsfyi.com | GET, POST | Mailflare login; connect or disconnect Google for the Earth Pebble app, and show the person's Earth link |
| `/earth/callback` | mail.williamsfyi.com | GET | Google's redirect; signed state + this browser's one-time cookie + PKCE |
| `/earth-api/token` | actions.williamsfyi.com | GET | Per-person Earth token (from `PINS_SECRET`); returns a short-lived, read-only Google access token |
| `/`, `/privacy`, `/terms` | earth.williamsfyi.com | GET | Public: Earth's home page, privacy policy and terms (Google's consent screen links here). Sources in `worker/earth-site/`, embedded by `node tools/build-tasks-notes.mjs` |
| `/post/privacy` | williamsfyi.com | GET | Public: the privacy policy for Post, the Android app (Google Play links here). Only this path is routed to the Worker. Source `site/post-privacy.html`, embedded by `node tools/build-tasks-notes.mjs` |

**Earth (Pebble).** Each person connects their own Google account at `mail.williamsfyi.com/earth`. The refresh token
stays in their `EarthStore` Durable Object (binding `EARTH`), AES-GCM encrypted with a key derived from
`ACTION_SECRET`; the Google client secret is a Worker secret. The Pebble app only keeps the per-person Earth link and
trades it for an access token. If Google ends a sign-in, the error goes to Discord and `/earth` asks to connect again.

**`scheduled`** runs every minute and clears or deletes notifications for the 10 newest messages per mailbox
that were read, moved or trashed. It also delivers any queued mail (below).

**Mail is never lost.** If Mailflare can't take an email (down, or `MAILFLARE_URL` answering with something that
isn't Mailflare), the Worker keeps it in the `MAIL_QUEUE` KV namespace for up to 30 days and the cron job hands it to
Mailflare as soon as it answers again, with its notification. Meanwhile mail for `BACKUP_FOR` is also forwarded to
`BACKUP_FORWARD_TO` (a verified Email Routing address) so it can be read. Every failure is logged as an error, which
Workers Issues sends to Discord. Only if the queue itself can't be written does the Worker fall back to a temporary
failure, so the sender retries.

## Configuration

Plain variables go in `wrangler.toml`; secrets only through `npx wrangler secret put <NAME>`.

| Variable | Kind | Used for |
| --- | --- | --- |
| `MAILFLARE_URL` | plain | Mailflare base URL (https only): `https://mail.williamsfyi.com` (the bare domain is the landing page) |
| `BACKUP_FORWARD_TO` | plain | Optional: verified Email Routing address that gets a copy while Mailflare is down |
| `BACKUP_FOR` | plain | Optional: comma-separated recipients whose mail is copied to `BACKUP_FORWARD_TO` |
| `MAIL_QUEUE` | binding | KV namespace holding mail Mailflare couldn't take yet |
| `NTFY_URL` | plain | ntfy server (https only) |
| `NTFY_TOPIC` | plain | Topic for the main mailbox (default `mail-chris`) |
| `NTFY_PRIORITY` | plain | Optional. New mail is urgent (5) unless this sets 3 (normal) or 4 (high); never below 3, so it always buzzes and the Pebble shows it |
| `WORKER_ORIGIN` | plain | Where notification buttons point, e.g. `https://actions.williamsfyi.com` |
| `ACCESS_TEAM_DOMAIN` | plain | Optional fallback: `<team>.cloudflareaccess.com` |
| `ACCESS_AUD` | plain | Optional fallback: AUD tag of an Access app, if one is ever used |
| `INBOUND_WEBHOOK_SECRET` | secret | Signs inbound mail to Mailflare |
| `ACTION_SECRET` | secret | Signs notification buttons |
| `SYNC_SECRET` | secret | Mailflare outbound webhook |
| `PINS_SECRET` | secret | Derives per-mailbox Pebble tokens |
| `NTFY_TOKEN` | secret | ntfy publish, clear and delete |
| `EARTH_CLIENT_ID` | plain | Google OAuth client for Earth (redirect URI `https://mail.williamsfyi.com/earth/callback`) |
| `EARTH_CLIENT_SECRET` | secret | That client's secret |
| `EARTH` | binding | Durable Object `EarthStore`, one per person |
| `MAILFLARE_JMAP_TOKEN`, `JMAP_TOKEN_SARAH`, `JMAP_TOKEN_OLIVIA`, `JMAP_TOKEN_DOM` | secret | JMAP tokens per mailbox |

## Deploying

**From GitHub (no tools on your computer).** `.github/workflows/deploy-worker.yml` runs `wrangler deploy` with
`worker/wrangler.deploy.toml` (plain settings only; secrets stay in Cloudflare). Add one repository secret,
`CLOUDFLARE_API_TOKEN`, made in Cloudflare from the **Edit Cloudflare Workers** token template, then run **Actions →
Deploy Worker → Run workflow** (or `gh workflow run deploy-worker.yml`). It deploys `main` unless you pick another ref.
This is the way to apply Durable Object migrations (Clock), which the dashboard can't do.


```sh
git config core.hooksPath .githooks       # once per clone: blocks commits that contain secrets
node tools/new-secrets.mjs                # fresh ACTION_SECRET, SYNC_SECRET, PINS_SECRET
cd worker
cp wrangler.toml.example wrangler.toml    # fill in hostnames
npx wrangler secret put ACTION_SECRET     # repeat for every secret above
npx wrangler deploy
```

Serve `site/` at the root of williamsfyi.com with Caddy (`vps/Caddyfile.example`) or Cloudflare Pages.

## App appearance

- The Worker serves Mailflare's manifest with the dark surface colour (`#202124`), so Android draws a dark system bar instead of a white strip. An installed app picks this up at Chrome's next manifest check (usually within a day), or straight away if you remove and reinstall it.
- Rows loaded by pull-up swipe exactly like Mailflare's own rows: right shows blue **Mark read** (or **Mark unread** on a read message), left shows green **Archive**. The pull-down and pull-up messages stay hidden during a sideways swipe.

## Remaining limits

- The cron job re-clears already-read notifications each minute (about 40 harmless extra ntfy calls a minute).
- The gesture script depends on Mailflare's page structure; a Mailflare update can break pull-up until the selectors are adjusted.

## Notifications: Mailflare push and ntfy, kept in sync

New notification features go into Mailflare's built-in browser push (Chrome / WebKit Web Push from the PWA)
first. ntfy stays as the always-buzzing backup that carries the Pebble's three buttons.

Every new email produces two notifications:

- **ntfy** at urgent priority (5), so it shows at once even on a sleeping phone and the Pebble shows it with **Archive**,
  **Delete** and **Mark Read**. `NTFY_PRIORITY` can lower it to 4 or 3, never below 3.
- **Mailflare's own push** (Settings → Inbox → Notifications, after `VAPID_*` keys are set on Mailflare's server), with
  **Archive** and **Delete** buttons added by the Worker through a small patch in front of Mailflare's `/sw.js`.
  Chrome allows two buttons; tapping the notification opens the email, which marks it read.

All buttons go through the same JMAP actions as the swipes, and every action clears the ntfy notification. Mailflare
push notifications disappear when the email is handled from them, or when it is opened or swiped in the app.
If an action fails (for example the login expired), a "Could not…" notice links to the email.

## Separate apps on their own hosts

Each app lives on its own hostname, the way Gmail, Calendar and Keep do:

- `mail.williamsfyi.com`: Mailflare's inbox
- `calendar.williamsfyi.com`: Mailflare's Calendar (and booking pages)
- `drive.williamsfyi.com`: Mailflare's Drive
- `contacts.williamsfyi.com`: Mailflare's Contacts
- `notes.williamsfyi.com`: Tasks & Notes
- `clock.williamsfyi.com`: Clock
- `photos.williamsfyi.com`: Photos

A browser lets one site install only one app at its root, so separate hosts are what let each one install as an
independent app with its own icon, window, service worker and notifications. The apps menu in each one opens the
others in their own installed app (or a new tab). The old `/calendar`, `/drive`, `/contacts`, `/tasks-notes` and
`/clock` addresses on Mail redirect. Public share and booking links (`/d/…`, `/c/…`, `/book/…`) stay on Mail.

**Calendar, Drive and Contacts** are Mailflare's own pages, served on their host by the Worker: only that app's
pages (any other Mailflare page goes to the app it belongs to), plus Mailflare's API, live updates (WebSocket),
scripts and styles. Each has its own manifest and icon (`worker/calendar-icons`, `worker/drive-icons`,
`worker/contacts-icons`; `icon.svg` is the source, the PNGs are rendered from it and embedded by
`tools/build-tasks-notes.mjs`). Inside Mailflare's pages, a link to another app's page opens that app.

**Sign-in.** There is still only Mailflare's login. When you open notes or clock without a session, it sends you
to `mail.williamsfyi.com/__app-login`, which checks your Mailflare login and returns a sealed, single-use hand-off
(AES-GCM, key derived from `ACTION_SECRET`, valid 60 seconds, tied to a cookie set by the app that asked). The app
then keeps its own copy of the Mailflare session cookie, only on its own host. Calls to `/api/*` on notes and clock
are passed to Mailflare unchanged after a same-origin check, so Drive, the Assistant and sign-out work as before.

**Setup.** The custom domains for all five app hosts are in `wrangler.deploy.toml`; deploying creates their DNS
records and certificates. If `mail.williamsfyi.com` is ever put behind Cloudflare Access, add the other hosts to
the same Access application. Apps installed from the old addresses should be removed and installed again from the
new ones.

## Contacts

`contacts.williamsfyi.com` is Mailflare's own Contacts page with additions on top (`worker/contacts-addon.js` and
`.css`, embedded by `tools/build-tasks-notes.mjs` and added to the page only on that host):

- **Title at the top:** the app's icon and name sit in the top bar (like the other apps), and the page's big
  "Contacts" heading is gone, so the list starts higher.
- **Home screen:** your **My Card** at the top, then everyone A–Z in clean rows (photo, name with the last name in
  bold, company or group underneath) with letter headings and an A–Z index down the side. The whole address book is
  shown, not just the 500 Mailflare's list holds. **Swipe left** for Group, Hide and Delete (a full swipe deletes,
  after a confirm); **swipe right** to make a favorite. On a computer the same actions appear when you hover a row.
- **Search in the top bar:** Mailflare's top search bar becomes **Search contacts (press / to focus)**, like Tasks &
  Notes, and the separate search box on the page is removed.
- **Favorites and groups:** a star on every contact, and chips above the list: All, Favorites, Family (built in:
  the family mailboxes) and your own groups (**+ Group**, or from a contact's card). Press **F** to switch to
  Favorites.
- **Contact card:** tap a contact (or its card button) for several emails, phones (with Call and Message),
  addresses (opens Maps), company, job title, birthday and notes. It starts from anything Mailflare imported;
  the name is saved in Mailflare too, so Mail shows it.
- **Photos:** on a contact's card (or My Card), tap the picture or **Add Photo / Edit** to choose a photo from your
  Drive (every folder, plus photos shared with you, searchable by name) or from this device, or to remove it. It's
  cropped to a square and saved in Mailflare, so Mail shows it too.
- **Clean up:** hides automated senders (no-reply, notifications, newsletters…) and merges duplicates (one name,
  several addresses) into one card. Nothing is deleted: **⋯ → Show hidden contacts** brings hidden ones back, and a
  merge can be undone from the card.
  To remove them for good, Clean up also has **Delete all hidden contacts** (and **Delete selected** for automated
  senders), each behind a confirm popup. Blocked senders are skipped so they stay blocked, and a deleted contact
  stays hidden if Mailflare adds it back when they write again.
- **vCard:** **⋯ → Import contacts** sends a .vcf through Mailflare's own importer (photos left out);
  **⋯ → Export contacts** downloads everyone (not hidden) as a .vcf, with full cards and groups. Export reads the
  whole address book, past the 500 Mailflare's list shows, by searching domain by domain.
- **Contacts settings** (⋯ → Contacts settings…, or **Settings → Contacts** in Mail): **Add people who email you**.
  Mailflare adds everyone who emails you (contact source `inbound`). With this off, the Worker removes each new one as
  the email arrives (when a phone reports the notification through `/pwa-seen`, using that person's session), and
  Contacts removes any it missed when opened. Only untouched ones go: never anyone you emailed, imported, edited,
  favorited, grouped, hid, blocked, gave a photo or allowed images from, nor family. The setting also offers to remove
  the ones already added that way. It's kept per person in their `MailNotify` Durable Object (`/mf-settings`).
- **Contacts without an email:** Mailflare's address book is keyed by email, so its importer can't take them. The
  import reads those cards itself (name, phones, addresses, company, job title, birthday, notes) and keeps them in
  `Contacts.json` in Drive, so every contact in the file comes in. They show in the list, search, favorites, groups
  and exports like anyone else; importing the same file again doesn't add them twice. Add an email on the card and
  the contact moves into Mailflare, so Mail can suggest it (photos need an email too).
- **Start over:** **⋯ → Delete all contacts…** removes every contact from your own Mailflare address book (each
  family member has their own), after you download a backup if you like and type DELETE. Blocked senders are kept.
  Favorites, cards and hidden marks start over on every device, and it then offers to import a fresh .vcf.

Mailflare stores a name, address, photo and blocked flag per contact. Everything else is kept in your own
Mailflare Drive (**Contacts** folder, `Contacts.json`), merged per contact so two devices never overwrite each
other.

## Tasks & Notes

`notes.williamsfyi.com`, opened from Mailflare's apps menu (Inbox, Calendar, Drive, Contacts,
**Tasks & Notes**). It works like iOS 6 **Notes** and **Reminders**, in Mailflare's look (light and dark follow
Mailflare's theme setting, and it uses Mailflare's own Geist font).

- **Notes:** the first line is the title; notes are listed newest first with time / Yesterday / weekday / date;
  search through note text; previous / next arrows; Email (opens a Mailflare draft), Print and Copy; delete with
  confirmation (swipe left on a phone); a note left empty is discarded. All Notes, My Notes and Family Notes.
- **Reminders:** lists with counts, create / rename / reorder / delete lists (pencil next to Reminders), type a
  reminder and press Enter for the next one, tap the circle to complete, details with **Remind me on a day**,
  Repeat, Priority (! !! !!!), List and Notes. Completing a repeating reminder creates the next one. **Scheduled**
  shows a month calendar with the reminders due on each day; **Completed** lists finished reminders.
- **Autosave:** about one second after you stop typing, and again when you leave the page. The status at the bottom
  of the sidebar says Editing…, Saving… or Saved to Mailflare Drive.
- **Storage: Mailflare Drive.** Nothing is kept by the Worker. Each person's notes and reminders are
  `Notes.json` and `Reminders.json` in a **Tasks & Notes** folder in their own Drive; family notes and lists are
  in **Tasks & Notes (Family)**, shared (edit) with every family mailbox. Saves merge item by item, so two devices
  or two people editing at once never overwrite each other. Each save replaces the file; old copies go to Drive's
  trash and are removed for good after 30 days.
- **Sign-in:** only Mailflare's own login. The page is served to signed-in family members; signed-out visitors go
  to Mailflare's login.
- **Alerts:** reminders show a Chrome / WebKit notification through its own service worker at their time while
  Tasks & Notes is open (in any tab or the installed app). Location reminders from iOS are not included.

The page source is `worker/tasks-notes.html`. After editing it, run `node tools/build-tasks-notes.mjs` to embed it
into `WORKER.js`, then deploy.

### Install Tasks & Notes as its own app

Tasks & Notes has its own app manifest (`notes.williamsfyi.com/manifest.webmanifest`) and icon, so it installs separately
from the Mailflare inbox: open it, then use **Install Tasks & Notes** at the bottom of the sidebar, Chrome's install
icon in the address bar, or on a phone the browser menu → **Install app** / **Add to Home Screen**. Long-press the
installed icon for **New Note** and **New Reminder** shortcuts. Press **N** to start a new note (or reminder). On a
phone, a **New Note** button sits bottom-right like Mailflare's Compose button.

The icon is original artwork in `worker/tasks-notes-icons/` (`icon.svg` is the source; the PNGs are rendered from
it). `tools/build-tasks-notes.mjs` embeds the page and the icons into `WORKER.js`.

### Tasks & Notes on Pebble

`pebble/tasks-notes/` is a Pebble watch app for every Pebble with the same lists, reminders and notes, kept in sync
with the web app through Mailflare Drive: check reminders off, add them and notes by voice, see Scheduled and
Completed, read notes, and get a buzz at a reminder's due time (done or snooze from the watch). Sign-in is
Mailflare's own (email, password, 2-step code) on `mail.williamsfyi.com/pebble/tasks`, a page the Worker serves for
the Pebble app's settings. See [`pebble/tasks-notes/README.md`](pebble/tasks-notes/README.md).

![Tasks & Notes for Pebble](pebble/tasks-notes/store/banner-720x320.png)

### Post on Pebble

`pebble/post/` is Post for every Pebble: the inbox on the wrist, like Gmail on a Wear OS watch. Read emails, archive,
delete, star, mark read or unread, reply or reply all (quick replies or voice) and react with hand-drawn emoji (sent
the way Gmail sends reactions). It signs in like Post for Android, with a Mailflare device key from
`mail.williamsfyi.com/pebble/post`, and speaks JMAP, so every change happens on the server and shows in Post
everywhere. See [`pebble/post/README.md`](pebble/post/README.md).

![Post for Pebble](pebble/post/store/banner-720x320.png)

## Photos

`photos.williamsfyi.com` is iOS 17's Photos app over Mailflare Drive, with the same header, apps menu and Assistant as
the other apps. It's right under Inbox in every apps menu. Nothing is copied: every photo and video in your Drive
(any folder, plus what family members share with you) is the library, and the page reads it through Mailflare's own
Drive API with your session.

- **Library**: Years, Months and All Photos (newest at the bottom, like iOS), pinch or Ctrl + scroll to zoom the
  grid, dates from the photo's own EXIF data when it has it.
- **For You**: Memories (On This Day, busy months, a year in photos, your favorites), Featured Photos, Recently Added.
- **Albums**: Drive folders that hold photos are the albums. New Album makes a Drive folder; Add to Album moves the
  photos into it (a Drive file lives in one folder). Shared Albums group what each person shares with you. Media
  Types (Videos, Screenshots, Animated) and Utilities (Duplicates, Hidden, Recently Deleted).
- **Recently Deleted** is Drive's trash: Recover puts photos back where they were, Delete removes them for good.
- **Favorites and Hidden** are saved in Drive (`Photos/Library.json`), so every device agrees.
- **Viewer**: swipe between photos, swipe down to close, pinch, double-tap or scroll to zoom, filmstrip, Share,
  Favorite, Info (name, date, size, album, Show in Drive) and Delete; videos play inline. Keys: ← →, F, I, Delete,
  Esc.
- **Select**: tap or drag across photos, then Share, Delete, Add to Album, Favorite, Hide or Download.
- **Import**: from the + menu, an album's menu, or by dropping files on the window (into the `Photos` folder or the
  open album), with Drive's resumable upload.

Thumbnails are made once in the browser and kept in its cache, so Drive serves each photo in full only when you open
it. The icon is original artwork in `worker/photos-icons/` (`icon.svg` is the source). The page source is
`worker/photos.html`; `tools/build-tasks-notes.mjs` embeds it and the icons into `WORKER.js`.

## Android app: Post

`android/` is **Post**, a native Android email app for Google Play and the main way to read Mailflare mail on a phone. Jetpack Compose and Material 3 Expressive screens sit on top of Ltt.rs's JMAP data layer, with Twake Mail-style extras (signatures, vacation responder, folders, safe HTML). It signs in to Mailflare with the password and 2-step code through `/api/auth/device`, which gives it a revocable device key, and works with any other JMAP server too.

Notifications work like Sterna Mail's: an always-open JMAP EventSource to Mailflare in a foreground service, so new mail is announced at once with no Google services, one notification per conversation, quick actions (Reply inline, Archive, Delete, Mark read), quiet hours, and a battery-saver mode per account. Details, building and releasing: `android/README.md`.

One server-side improvement helps it and every other JMAP client: set `APP_URL=https://mail.williamsfyi.com` in Mailflare's environment, so its JMAP session stops announcing `https://0.0.0.0:3000/…` (Post works around this itself).

## Android apps: Post Calendar and Post Contacts

**Post Calendar 2.0** is a full calendar app built on Etar, licensed GPL-3.0, in its own public repo: [supchris86/post-calendar](https://github.com/supchris86/post-calendar). It uses the same sync and Worker wake-ups as below. `android/calendar/` here is Post Calendar 1.0, the sync-only app it replaces. Store graphics: `android/store/calendar/` and `android/store/contacts/`.

Post stays an email client. Two small separate apps put Mailflare's calendar and contacts on the phone, both ways over CalDAV/CardDAV, each under an Android account named by the mail address: **Post Calendar** (`android/calendar/`, `com.post.calendar`), which calendar apps and the Pebble app (Settings → Calendar → Calendars) list under that address, and **Post Contacts** (`android/contacts/`, `com.post.contacts`), which the Contacts app shows. They share `android/davsync/`. Each app's screen has a button that opens Mailflare's own web app (calendar.williamsfyi.com, contacts.williamsfyi.com), where events and contacts are viewed and edited.

It needs Mailflare's **Admin → General → Calendar and contacts sync** on, `TRUST_PROXY=1` on the VPS (Caddy is the proxy), and an app password from **Settings → App passwords** with "Calendar and contacts" on. The Worker passes `/dav/*` and `/.well-known/caldav|carddav` through on mail.williamsfyi.com (OPTIONS included). The apps register their Firebase tokens at `/__post-calendar-push` and `/__post-contacts-push` with the same app password (the Worker checks it with Mailflare's CalDAV principal and its addresses). When a change is made on calendar.williamsfyi.com, contacts.williamsfyi.com or Mailflare's calendar/contacts API, the Worker sends that person's Post Calendar or Post Contacts phones an encrypted wake-up (`{"@type":"PostDavChange"}`, at most every 5 s per kind) so they sync at once; Android also syncs every 30 minutes. Firebase needs Android apps for `com.post.calendar` and `com.post.contacts` in the same Firebase project as Post.

## Clock

`clock.williamsfyi.com` is iOS 10's Clock app in Mailflare's look, with the same header and Assistant as the inbox. It's in
Mailflare's apps menu below Tasks & Notes; its icon there, and the browser tab icon, is a small clock face that keeps
the time. Five tabs, as on iOS: **World Clock** (cities with day and hour offset; Edit to delete and reorder; + to
add any time zone), **Alarm** (time, repeat days, label, sound, snooze), **Bedtime** (wake time, days, hours of
sleep, a reminder before bed, a dial to drag bedtime and wake time, and Sleep Analysis), **Stopwatch** (laps with
fastest and slowest marked, digital and analog faces) and **Timer** (hours, minutes, seconds; pause and resume).
Keys: **1**–**5** switch tabs, **/** searches, **Space** starts and stops the stopwatch.

**Where it lives.** Each family member's clock is a Cloudflare Durable Object (`ClockStore`, binding `CLOCK` in
`wrangler.toml`). It wakes itself at the exact time something is due, so alarms and timers ring with the app closed.
iOS behaviours kept: snooze is 9 minutes and a one-time alarm turns off after it rings. **A ring keeps going until
Stop or Snooze:** the Object alerts again every 10 seconds, each time as a new notification (tag `clock-KEY#n`), so
the phone and the Pebble keep vibrating. The last six stay open, because Chrome ignores a Snooze or Stop pressed (on
the watch) on a notification that's already closed; pressing it on any of them quiets them all on the phone at once
and the Worker clears them everywhere else. A ring nobody answers stops after 2 hours. An open Clock page rings too, with its own tones, and keeps vibrating until Stop.

**Notifications: Chrome first, ntfy as the fallback.** Clock sends native Web Push (RFC 8291 encryption, VAPID) to
every browser where you pressed **Turn On** (Clock also asks when you save an alarm, start a timer or set up Bedtime).
They show as normal Chrome notifications with **Snooze** and **Stop**, stay up until answered, and on Android also
show on the Pebble. Stop on one device closes the notification on the others. ntfy is used only when no browser
accepts the push. Clock has its own service worker (`clock.williamsfyi.com/sw.js`, scoped to the whole host) and its own VAPID keys, kept in
each person's ClockStore, so it never touches the push subscription Mailflare's inbox uses. Account menu → **Pebble**
shows how many devices are on and sends a test notification.

**Pebble.** Account menu → **Pebble** shows two private links for your own watch setup (they use `PINS_SECRET`
and `WORKER_ORIGIN`):

- `GET /clock-api?user=…&token=…` lists alarms, the timer, Bedtime, what's ringing and the next alarm.
- `POST` the same link with `&do=snooze`, `&do=stop`, `&do=toggle&id=…`, `&do=delete&id=…`,
  `&do=add&time=06:30&label=Gym&repeat=1,3,5` (0 = Sunday), `&do=timer&seconds=600` or `&do=timer-cancel`.
- `GET /clock-api/pins?…` gives Pebble timeline pins for what rings in the next 48 hours.

### Clock on Pebble

`pebble/clock/` is a Pebble watch app for every Pebble with all of Clock, in the spirit of Alarmist and with every
picture drawn by hand: the next alarm, big; alarms (on/off, time, repeat days, snooze, name by voice, new, delete);
the timer with its ring, +1 minute, pause and cancel; the stopwatch with laps (fastest green, slowest red); Bedtime on
a 24-hour dial; and world clocks with a little day or night face for each city. When something rings, the watch
shows it with Snooze and Stop, and these reach every other device. The watch also wakes itself for what rings next,
so it rings with the phone out of reach. Sign-in is Mailflare's own (email, password, 2-step code) on
`mail.williamsfyi.com/pebble/clock`, the same page as Tasks & Notes. The phone then reads and changes the person's
ClockStore through `mail.williamsfyi.com/pebble/clock/api/…` with that session (checked with Mailflare's
`/api/auth/me`), saving the way the Clock page does, so the watch and the page never overwrite each other. On the
original Pebble and Pebble Steel the screens are plainer, to fit their memory. See
[`pebble/clock/README.md`](pebble/clock/README.md).

![Clock for Pebble](pebble/clock/store/banner-720x320.png)

### Post Clock (Android)

[Post Clock](https://github.com/supchris86/post-clock) is Clock as a native Android app (built on BlackyHawky's
Clock), signed in with Mailflare and using the same ClockStore through `mail.williamsfyi.com/pebble/clock/api/…`.
The phone keeps its own copy and rings by itself (even offline) with Clock's alarm screen. It registers a Firebase
token and RFC 8291 keys at `POST /pebble/clock/api/app-push` (`DELETE` drops it); on every save (an edit anywhere,
something starting to ring, Stop or Snooze anywhere) the ClockStore sends each phone an encrypted
`{"@type":"PostClockChange","rev":…,"ringing":[keys]}` (high priority while something rings), so Stop on the web or
the Pebble quiets the phone and the other way round. While a person has Post Clock, the ClockStore skips the ntfy
fallback. The Firebase project needs an Android app for `com.post.clock`.

**Icon and sounds.** The clock face is original artwork in `worker/clock-icons/` (a railway-style face; it does not
copy the Swiss railway clock that iOS 6 used). The tones are generated in the browser, not Apple's sounds.

**Setup.** Clock needs the Durable Object binding and migration from `wrangler.toml.example` in `wrangler.toml`.
Without them the page says so and the rest of the Worker keeps working.
