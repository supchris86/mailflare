# Cloudflare setup record

What is configured in Cloudflare for Mailflare, so it can be rebuilt or checked later.
No secret values are written here: those live only in Cloudflare.

Last updated: 4 December 2026, 9:55 PM Central, by testing the live addresses from outside.

## Worker

| Item | Value | Status |
| --- | --- | --- |
| Worker name | `mailflare-email-relay` | ✅ Live; code matches `worker/WORKER.js` on `main` |
| Web app route | `mail.williamsfyi.com/*` | ✅ Reaches the Worker |
| Custom domain | `actions.williamsfyi.com` | ✅ Reaches the Worker |
| Cron trigger | `* * * * *` | Not checked from outside |
| Email Routing | williamsfyi.com addresses → this Worker | Not checked from outside |

## Sign-in

**Decision (4 December 2026):** the site uses Mailflare's own sign-in, with Mailflare's 2-factor, not the Cloudflare Access page.
The Worker checks every pull-up and swipe with Mailflare (`GET /api/auth/me` with the `ep_session` cookie) and refuses anything
Mailflare does not confirm as a signed-in family mailbox.

Cloudflare Access is therefore **not used** for `mail.williamsfyi.com`. To remove it:
Zero Trust → Access controls → Applications → delete **Mailflare** and **Mailflare app files**.
The One-time PIN login method and the policies **Williams Family Allow** / **Mailflare public files** can stay; they do nothing without an app.

Access team domain, kept for reference: `williamsfyi.cloudflareaccess.com`.

Make sure 2-factor is turned on for every family account in Mailflare (Settings → Security in Mailflare).

## Worker variables and secrets

Workers → `mailflare-email-relay` → Settings → Variables and Secrets.

| Name | Type | Expected value | Status from outside |
| --- | --- | --- | --- |
| `ACCESS_TEAM_DOMAIN` | Text | Optional now; can stay or be deleted | Not needed with Mailflare sign-in |
| `ACCESS_AUD` | Text | Optional now; can stay or be deleted | Not needed with Mailflare sign-in |
| `WORKER_ORIGIN` | Text | `https://actions.williamsfyi.com` | Check with a test email (buttons appear and work) |
| `MAILFLARE_URL` | Text | Mailflare's address, starting `https://` | |
| `NTFY_URL` | Text | ntfy server, starting `https://` | |
| `NTFY_TOPIC` | Text | `mail-chris` | |
| `NTFY_PRIORITY` | Text | Optional. Leave unset for normal (3, buzzes); 4 or 5 for more urgency. 2 or lower is silent and the Pebble skips it | |
| `ACTION_SECRET` | Secret | new value from `tools/new-secrets.mjs` | Check with a test email |
| `SYNC_SECRET` | Secret | new value from `tools/new-secrets.mjs` | |
| `PINS_SECRET` | Secret | new value from `tools/new-secrets.mjs` | ✅ Set (`/timeline-pins` answers 401, not 503) |
| `INBOUND_WEBHOOK_SECRET` | Secret | same value as in Mailflare | |
| `NTFY_TOKEN` | Secret | ntfy token | |
| `AI_PROXY_SECRET` | Secret | new value from `tools/new-secrets.mjs`; the same value goes in Mailflare's AI settings as the API key | `/ai/v1/models` answers 401 without it, not 503 |
| `AI` | Binding (Workers AI) | from `[ai] binding = "AI"` in `wrangler.toml`, or Settings → Bindings → Workers AI | |
| `MAILFLARE_JMAP_TOKEN`, `JMAP_TOKEN_SARAH`, `JMAP_TOKEN_OLIVIA`, `JMAP_TOKEN_DOM` | Secret | JMAP tokens | |

Text values are applied as soon as you save; no redeploy is needed.

**If you ever deploy with `wrangler deploy`:** the template sets `keep_vars = true` so variables set in the dashboard are kept,
but any value written under `[vars]` in `wrangler.toml` replaces the dashboard value.

## Quick tests

| Test | Expected |
| --- | --- |
| Private window → `https://mail.williamsfyi.com` | Mailflare's own page with its Log in button |
| Private window → `https://mail.williamsfyi.com/manifest.webmanifest` | JSON with `"background_color":"#202124"` |
| `https://actions.williamsfyi.com/timeline-pins?user=chris@williamsfyi.com` | `401 Unauthorized` (no token) |
| Signed in on the phone → pull up at the bottom of the inbox | 20 more messages load |
| Send yourself a test email | Notification has Archive / Delete / Mark Read buttons that work on the Pebble |
| Any route answers `503 Service not configured` | A variable or secret for that route is missing |

## Backups

- Computer: `Documents\Mailflare-backups\Mailflare-backup-2026-12-04-1745.zip` (project, both Worker versions, write-up, checksums)
- GitHub: branch `backup-2026-12-04` (state of `main` before the setup review)
- Cloudflare: Workers → `mailflare-email-relay` → Deployments keeps earlier versions for rollback
