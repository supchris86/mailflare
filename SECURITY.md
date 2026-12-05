# Security

Everything in this project is **deny by default**: a request that cannot prove who it is gets refused,
and a route whose protection is not configured answers `503` instead of running unprotected.
No setup is unbreakable, but every path into the mail now needs a valid identity or signature.

## What protects each route

| Route | Who may call it | How it is checked | If not configured |
| --- | --- | --- | --- |
| Inbound email | Cloudflare Email Routing | Signed to Mailflare with `INBOUND_WEBHOOK_SECRET` (HMAC-SHA256) | Mail is not relayed (Cloudflare retries) |
| `mail.williamsfyi.com/*` (web app) | Family members | Cloudflare Access login, then Mailflare's own login | Access blocks the hostname |
| `/load-more` | Signed-in family member | Access JWT verified in the Worker (RS256, issuer, audience, expiry). Mailbox comes from the JWT email, never from the URL | `503` |
| `/pwa-action` | Signed-in family member, from the app's own pages | Access JWT + `Origin` must be `https://mail.williamsfyi.com` + POST only | `503` |
| `/mail-action` | ntfy / Pebble buttons | Per-message HMAC signature over action, mailbox, message id and expiry (30 days). Changing any part breaks it | `503` |
| `/open` | Notification links | Same per-message signature. Always redirects to the app's fixed address | Redirect only |
| `/mailflare-sync` | Mailflare's outbound webhook | `SYNC_SECRET` (its own secret), constant-time compare, 64 KB body limit | `503` |
| `/timeline-pins` | Pebble | Per-mailbox token = HMAC(`PINS_SECRET`, mailbox). One token reads one mailbox | `503` |
| Anything else | Nobody | `404` | |

Other protections:

- No wildcard CORS; cross-origin preflights are refused.
- Every Worker response carries HSTS, `nosniff`, `X-Frame-Options: DENY`, `no-referrer`, a locked-down CSP and `no-store`.
- Proxied Mailflare pages keep Mailflare's CSP, lose `X-Powered-By`, and gain HSTS, `DENY` framing and COOP.
- Errors return generic messages; details go to Worker logs only, never secrets or tokens.
- Inputs are validated: message ids `[A-Za-z0-9_-]{1,128}`, offsets 0 to 10,000, known actions only.
- The Worker only follows a JMAP `apiUrl` on Mailflare's own origin, so a bad session answer cannot leak a token.
- `workers_dev = false` and `preview_urls = false`: the Worker has no public `*.workers.dev` address.
- The landing page runs no scripts, self-hosts its font, and has a strict CSP.
- ntfy denies all anonymous access; each person can only read their own topic.
- `.gitignore` excludes every file that can hold a secret, and the pre-commit hook blocks commits that look like they contain one.

## One-time setup (do these in order)

The new Worker refuses requests until these are done, so set them up before you deploy it.

1. **Rotate the old action secret.** The old `ACTION_SECRET` was sent inside every notification, so treat it as exposed.
   Run `node tools/new-secrets.mjs` and use the new values below. Old notification buttons stop working; new mail gets new buttons.
2. **Cloudflare Access for the web app.** In Cloudflare Zero Trust → Access → Applications, add a self-hosted app for
   `mail.williamsfyi.com` (no path). Policy: Allow, Emails = the four family addresses.
   Login method: **One-time PIN** (Zero Trust → Settings → Authentication → add One-time PIN, then tick it on the app).
   The "Cloudflare" login method alone only works for people with a Cloudflare account, so the rest of the family would be locked out.
   Copy the app's **AUD tag** into `ACCESS_AUD`, and your team domain into `ACCESS_TEAM_DOMAIN`.
   The team domain is the address of your Access sign-in page (yours: `williamsfyi.cloudflareaccess.com`; if you rename it, update `ACCESS_TEAM_DOMAIN` too).
   Then add a **second** Access application with one public hostname row per file, all on `mail.williamsfyi.com`:
   `manifest.webmanifest`, `icon-192.png`, `icon-512.png`, `icon-maskable-512.png`, `api/branding/icon` (exact paths).
   Policy action **Bypass**, include **Everyone**. These files hold no mail; Android needs them without a login to update
   the installed app, and the landing page shows the Mailflare logo from `api/branding/icon`.
   See `docs/cloudflare-setup.md` for the current state and quick tests.
3. **Actions hostname.** Add `actions.williamsfyi.com` as a custom domain for the Worker (see `wrangler.toml.example`).
   Do **not** put it behind Access: ntfy and Mailflare call it. Set `WORKER_ORIGIN = https://actions.williamsfyi.com`.
4. **Secrets.** `npx wrangler secret put` each of: `ACTION_SECRET`, `SYNC_SECRET`, `PINS_SECRET`, `INBOUND_WEBHOOK_SECRET`,
   `NTFY_TOKEN`, `MAILFLARE_JMAP_TOKEN`, `JMAP_TOKEN_SARAH`, `JMAP_TOKEN_OLIVIA`, `JMAP_TOKEN_DOM`.
5. **Mailflare webhook.** Point Mailflare's outbound webhook at `https://actions.williamsfyi.com/mailflare-sync`
   with header `Authorization: Bearer <SYNC_SECRET>` (or `?token=<SYNC_SECRET>` if headers are not supported).
6. **Pebble.** For each person, run `PINS_SECRET=... node tools/make-pins-token.mjs <address>` and put that token in their Pebble app.
7. **ntfy.** Apply `vps/ntfy/server.yml.example` (`auth-default-access: deny-all`) and give each person read-only access to their own topic.
   Rotate `NTFY_TOKEN` while you are there.
8. **Deploy:** `cd worker && npx wrangler deploy`.
9. **Check it:** open `https://mail.williamsfyi.com/load-more` in a private window. It should ask you to sign in through Access.
   Pull up in the app to load more; swipe to archive; tap a notification button.

## Keeping it that way

- **GitHub:** keep the repo private, turn on two-factor authentication, secret scanning and push protection.
  Run `git config core.hooksPath .githooks` once per clone to enable the secret check.
- **Your computer:** turn on BitLocker (Settings → Privacy & security → Device encryption) so the Documents\Mailflare folder is encrypted at rest.
- **Rotate** `ACTION_SECRET`, `SYNC_SECRET`, `PINS_SECRET` and `NTFY_TOKEN` at least yearly, and right away if one might have leaked.
  Rotating `ACTION_SECRET` voids every notification button; rotating `PINS_SECRET` voids every Pebble token.
- **Removing someone's access:** remove their address from the Access policy and from `FAMILY` in `WORKER.js`, delete their JMAP token secret, and revoke their ntfy user.

## Reporting a problem

This is a private family project. If you find a security problem, tell Chris directly; do not open a public issue.
