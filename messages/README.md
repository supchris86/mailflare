# Messages

Your Google Messages texts (SMS, RCS, group chats, reactions, pictures and videos) inside Mailflare, at
`mail.williamsfyi.com/messages`, and in Post for Windows and Mac. Your phone stays the phone: Google Messages remains
the default SMS/RCS app and keeps sending and receiving from your number. Mailflare reads and sends through the same
connection Google Messages for Web uses.

```
Google Messages (phone) ──► Google ──► mautrix-gmessages ──► Continuwuity (private Matrix server)
                                                                     ▲
Mailflare web app / Post for Windows & Mac ──► Worker /messages ──► Caddy ──► messages-api
```

| Piece | What it does |
| --- | --- |
| [`mautrix-gmessages`](https://github.com/mautrix/gmessages) | Keeps the Google Messages for Web session with your phone (paired with your Google account, or a QR code where Google still offers one). Brings in chats, history, group chats, read receipts, reactions and full-size media, and sends what you write. |
| [Continuwuity](https://continuwuity.org) | A small Matrix server the bridge needs. Private: no federation, no public port. |
| `api/` (messages-api) | The translator. Signs each family member in to Matrix as themselves (an appservice token, so no passwords), keeps their chat list up to date (`/sync`), and offers the Messages app a small API: chats, messages, send, pictures, reactions, read, new chats, pairing. |
| `worker/messages.js` | Serves the app and passes its API to messages-api after checking the Mailflare sign-in, like every other app. Media from strangers that isn't a plain picture, video or audio file is downloaded, never shown in the page. |
| `worker/messages.html` | The web app. |
| `windows/frontend/components/messages/`, `windows/rust-core/src/app/messages_api.rs` | Messages in Post for Windows and Mac, with notifications for new texts while Post runs. |

Post for Android doesn't get Messages: the phone already has Google Messages.

## Set it up

On the VPS, in a copy of this folder (for example `/opt/messages`):

```sh
./setup.sh                       # secrets in .env, the bridge's config and registration
docker compose up -d --build     # Continuwuity, the bridge and messages-api
./first-run.sh                   # once: hands messages-api Continuwuity's one-time first-run token
docker compose logs -f messages-api   # wait for "Ready"
```

On first start messages-api registers the bridge with the Matrix server by itself (through the server's admin room).

Then:

1. **DNS:** an `A` record `messages.williamsfyi.com` → the VPS (DNS only, grey cloud: Caddy has the certificate).
2. **Caddy:** add the `messages.williamsfyi.com` block from `vps/Caddyfile.example` and reload Caddy.
3. **Worker:** add the secret `MESSAGES_SECRET` (Cloudflare → Workers → mailflare-email-relay → Settings → Variables
   and Secrets) with the value from `.env`. `MESSAGES_URL` is already in `wrangler.deploy.toml`. Deploy the Worker.
4. **Pair your phone:** open `mail.williamsfyi.com/messages` (or Messages in Post). Google Messages pairs with the Google
   account now (Google removed QR pairing in the US): sign in to Google in a private browser window, copy a request from
   Messages for web as cURL (developer tools → Network), paste it into the page, then tap the matching emoji in Google
   Messages on the phone. "Pair with a QR code instead" is still there where Google offers it. Each family member pairs
   their own phone.

## Good to know

- **Your phone has to be online** (Wi-Fi or mobile data), like Google Messages for Web. If it's off, new texts arrive
  when it's back.
- **Staying signed in:** Google Messages pairs through your Google account, and the bridge keeps that Google sign-in
  alive. What helps it last:
  - Keep the bridge up to date (see Updating). Since late December 2026 it saves the cookies each time Google renews
    them; before that, a restart could go back to older ones that Google had already replaced.
  - Sign in with Post's **Sign in with Google**, or in a **Firefox** private window. Chrome and Edge can tie a Google
    sign-in to the computer (device-bound sessions), and a sign-in tied to your PC soon stops working on the server.
    Post's sign-in window turns that off.
  - After signing in in a private window, close it without signing out.
- **If Google ends the sign-in anyway**, the app says so and offers **Sign in again**. That repairs the pairing in place:
  the same chats stay, and there's usually nothing to tap on the phone. A short "Reconnecting" banner only means the
  bridge was restarting.
- **History:** the bridge brings in the last 50 chats when you pair, and each chat's recent messages; older messages
  load as you scroll up.
- **Notifications:** Post for Windows and Mac notify you about new texts while running. The web app notifies you while
  it's open (menu → Turn on notifications). Your phone keeps its own Google Messages notifications; mute them there if
  you only want Mailflare's.
- **Your texts live on your VPS** (`data/`): the Matrix server keeps the chats the bridge brought in. Back up `data/`
  (it also holds the pairing). Unpairing (menu → Unpair your phone) ends the session; Google Messages on the phone
  shows it under Device pairing too.
- **Unofficial:** mautrix-gmessages speaks Google's own web protocol. Google could change it; the bridge usually
  follows within days (`docker compose pull && docker compose up -d`).

## Updating

```sh
docker compose pull && docker compose up -d --build
```

## Tests

```sh
cd api && npm ci && npm test     # chat model, QR codes, and end to end against a fake Matrix server and bridge
```

## Licences

mautrix-gmessages is AGPL-3.0 and Continuwuity is Apache-2.0; both run as their own published images, unchanged.
messages-api is MIT, like the rest of this repository. `qrcode-generator` (MIT) draws the pairing QR code.

## Notifications

New texts reach the Messages PWA as push notifications even while it's closed: menu (⋮) → **Turn on notifications**
on each device. messages-api sends standard Web Push (VAPID keys made on first start, kept with the subscriptions in
`data/api/push.json`); Chrome and Android deliver it through Firebase Cloud Messaging, Safari and Firefox through their
own push services, so no Firebase project or key is needed. The notification has **Mark as read**; tapping it opens the
chat. Nothing is shown for the chat you're already looking at. Post for Windows and Mac notify by themselves.
