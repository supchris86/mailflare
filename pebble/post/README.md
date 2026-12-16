# Post for Pebble

Your inbox on your wrist, like Gmail on a Wear OS watch: check your inbox, read emails, archive, delete, star,
mark as read or unread, reply or reply all, and react with emoji. Signed in with your Mailflare account the same
way as Post for Android, and everything you do happens on the server, so it shows in Post everywhere.

![Post for Pebble](store/banner-720x320.png)

## What it does

| Screen | What you can do |
| --- | --- |
| Inbox | Newest first: sender, subject, preview and time. Unread mail is bold with an orange dot; stars and attachments are marked. The header shows how many are unread. SELECT reads an email; hold SELECT for its actions; **Load more** at the end |
| Email | The sender (with their initial, as in Gmail), when it came and who it went to (`to me, Sarah`), the subject and the text. Opening an email marks it read. UP/DOWN scroll; SELECT opens the actions |
| Actions | **Reply**, **Reply all** (when others were copied), **React**, **Archive**, **Delete**, **Star / Unstar**, **Mark unread / read** |
| Reply | A quick reply (Thanks!, Sounds good., Got it, thanks., ... edit them in Settings) or **Speak a reply** on watches with a microphone. A two-second bar lets BACK cancel before it goes |
| React | Six hand-drawn emoji: thumbs up, love, haha, wow, sad, hooray |

- **Replies** thread properly (`Re:`, `In-Reply-To`, `References`), quote the email below, go out from your own
  address and are filed in Sent. Reply all copies everyone except you. Replying to an email you sent goes to the
  people you sent it to.
- **Reactions** go out the way Gmail sends them (a `text/vnd.google.email-reaction+json` part), so Gmail shows
  them as a reaction on the email; other mail apps show the emoji as a short reply. If a server won't take the
  reaction part, Post sends the emoji as a plain reply instead.
- **Archive and Delete** act on the whole conversation, as in Gmail. Deleting something already in Trash
  removes it for good.
- **Offline:** the inbox stays on the watch and opens without the phone (an email shows its preview until the
  phone is back). Changes made without the phone wait on the watch, or on the phone if it is offline, and are
  sent when it is back.
- **Sync:** the phone checks for new mail every minute while Post is open, and right away when you open it.
  Mail notifications still come from Post for Android (or the web app) as usual.

## Signing in

Open the app's **Settings** in the Pebble phone app. It opens `mail.williamsfyi.com/pebble/post`, served by the
Mailflare Worker: sign in with your Mailflare email and password, then your 2-step code. Like Post for Android it
uses Mailflare's device sign-in (`/api/auth/device`), so the watch gets its own **device key** named
*Post for Pebble*, used only by the Pebble app to speak JMAP to Mailflare. **Sign out on this watch** revokes the
key. The same page edits the watch's **quick replies** (up to 10).

## How it talks to the mail server

The phone side (`src/pkjs/index.js`) speaks JMAP, the same protocol Post for Android uses:

| On the watch | JMAP |
| --- | --- |
| Inbox | `Email/query` (Inbox, newest first, one row per conversation) + `Email/get`, unread count from `Mailbox/get` |
| Read | `Email/get` with the text body; HTML-only mail is turned into text; quoted history and long links are trimmed |
| Archive / Delete | `Email/set` moving every email in the conversation to Archive / Trash (`Thread/get`) |
| Star, Read / Unread | `Email/set` on `$flagged` / `$seen` |
| Reply, Reply all, React | `Email/set` (a draft) + `EmailSubmission/set`, filed in Sent on success; the original gets `$answered` |

## Watches

Pebble and Pebble Steel (aplite), Pebble Time and Time Steel (basalt), Pebble Time Round (chalk), Pebble 2
(diorite), Pebble Time 2 (emery), Pebble 2 Duo (flint) and Pebble Round 2 (gabbro). The original Pebble and Pebble
Steel have 24 KB for the whole app, so they keep the newest 12 conversations and up to about 1,100 characters of
each email; the others keep 60 conversations and about 6,000 characters. Voice replies need a microphone (every
watch except the original Pebble and Pebble Steel).

## Building

```sh
cd pebble/post
pebble build                      # build/post.pbw
pebble install --emulator basalt
POST_DEMO=1 pebble build          # a sample inbox, touring the screens (for screenshots)
python3 store/make_banner.py      # needs the demo screenshots in /tmp/postpeb/shots
```

The **Pebble Post** GitHub Actions workflow builds every platform on each change under `pebble/post/` and puts the
.pbw and screenshots from every emulator on the `pebble-post-screens` branch.

## Files

| Path | What it is |
| --- | --- |
| `src/c/main.c` | The watch app: inbox, reader, actions, replies, hand-drawn emoji and icons, offline queue |
| `src/pkjs/index.js` | The phone side: Mailflare device key, JMAP, messages to the watch, offline outbox |
| `resources/images/menu_icon.png` | The launcher icon (Post's orange envelope) |
| `store/` | Store banner (`banner-720x320.png`, made by `make_banner.py`) and screenshots for every watch |
| `../../worker/WORKER.js` → `pebbleTasksPage(…, "post")` | The sign-in and quick replies page at `mail.williamsfyi.com/pebble/post` |

## Screenshots

Pebble Time (colour):

![Post on the Pebble Time](store/screenshots/basalt.png)

Pebble Steel (black and white):

![Post on the Pebble Steel](store/screenshots/aplite.png)

Pebble Time Round:

![Post on the Pebble Time Round](store/screenshots/chalk.png)
