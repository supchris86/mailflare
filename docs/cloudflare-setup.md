# Cloudflare setup record

What is configured in Cloudflare for Mailflare, so it can be rebuilt or checked later.
No secret values are written here: those live only in Cloudflare.

Last checked: 4 December 2026, 5:55 PM Central, by testing the live addresses from outside.

## Worker

| Item | Value | Status |
| --- | --- | --- |
| Worker name | `mailflare-email-relay` | ✅ Live; code matches `worker/WORKER.js` on `main` |
| Web app route | `mail.williamsfyi.com/*` | ✅ Reaches the Worker |
| Custom domain | `actions.williamsfyi.com` | ✅ Reaches the Worker |
| Cron trigger | `* * * * *` | Not checked from outside |
| Email Routing | williamsfyi.com addresses → this Worker | Not checked from outside |

## Cloudflare Access (Zero Trust)

**Team domain:** `williamsfyi.cloudflareaccess.com` (renamed on 4 December from the name Cloudflare first assigned)
This is the address of your Access sign-in page. You can rename it in Zero Trust → Settings → Custom Pages → Team domain;
it is not a secret. If you rename it again, update `ACCESS_TEAM_DOMAIN` at the same time, or every login will be refused. The Worker uses it to check that a login came from your Access.

| Access application | Destination | Policy | Login methods | Status |
| --- | --- | --- | --- | --- |
| Mailflare | `mail.williamsfyi.com` (no path) | Allow: the four family addresses | **One-time PIN** (plus Cloudflare, optional) | ⚠️ Only "Cloudflare" login is offered. Family members without a Cloudflare account cannot sign in. Add One-time PIN |
| Mailflare app files | `mail.williamsfyi.com/manifest.webmanifest`, `/icon-192.png`, `/icon-512.png`, `/icon-maskable-512.png`, `/api/branding/icon` | **Bypass**: Everyone | none | ⚠️ Not working: manifest and `icon-192.png` still show the sign-in page |

How to fix the two ⚠️ rows:

1. **One-time PIN:** Zero Trust → Settings → Authentication → Login methods → Add new → **One-time PIN**.
   Then open the Mailflare Access application → Login methods → tick **One-time PIN**. Save.
2. **Bypass app:** Zero Trust → Access → Applications → Add an application → Self-hosted.
   Add one public hostname row per file: domain `mail.williamsfyi.com`, path `manifest.webmanifest`;
   then `icon-192.png`, `icon-512.png`, `icon-maskable-512.png`, `api/branding/icon` (exact paths, no wildcard).
   Policy: action **Bypass**, include **Everyone**. Save. A more specific path wins over the main app,
   so these five files become public and everything else stays behind the login.
   Check: open `https://mail.williamsfyi.com/manifest.webmanifest` in a private window; it should show JSON, not a sign-in page.

## Worker variables and secrets

Workers → `mailflare-email-relay` → Settings → Variables and Secrets.

| Name | Type | Expected value | Status from outside |
| --- | --- | --- | --- |
| `ACCESS_TEAM_DOMAIN` | Text | `williamsfyi.cloudflareaccess.com` | Cannot check until you sign in through Access |
| `ACCESS_AUD` | Text | Access app → Mailflare → Overview → **Application Audience (AUD) Tag** | Cannot check until you sign in through Access |
| `WORKER_ORIGIN` | Text | `https://actions.williamsfyi.com` | Check with a test email (buttons appear and work) |
| `MAILFLARE_URL` | Text | Mailflare's address, starting `https://` | |
| `NTFY_URL` | Text | ntfy server, starting `https://` | |
| `NTFY_TOPIC` | Text | `mail-chris` | |
| `ACTION_SECRET` | Secret | new value from `tools/new-secrets.mjs` | Check with a test email |
| `SYNC_SECRET` | Secret | new value from `tools/new-secrets.mjs` | |
| `PINS_SECRET` | Secret | new value from `tools/new-secrets.mjs` | ✅ Set (`/timeline-pins` answers 401, not 503) |
| `INBOUND_WEBHOOK_SECRET` | Secret | same value as in Mailflare | |
| `NTFY_TOKEN` | Secret | ntfy token | |
| `MAILFLARE_JMAP_TOKEN`, `JMAP_TOKEN_SARAH`, `JMAP_TOKEN_OLIVIA`, `JMAP_TOKEN_DOM` | Secret | JMAP tokens | |

Text values are applied as soon as you save; no redeploy is needed.

**If you ever deploy with `wrangler deploy`:** the template sets `keep_vars = true` so variables set in the dashboard are kept,
but any value written under `[vars]` in `wrangler.toml` replaces the dashboard value.

## Quick tests

| Test | Expected |
| --- | --- |
| Private window → `https://mail.williamsfyi.com` | Access sign-in page offering One-time PIN |
| Private window → `https://mail.williamsfyi.com/manifest.webmanifest` | JSON with `"background_color":"#202124"` |
| `https://actions.williamsfyi.com/timeline-pins?user=chris@williamsfyi.com` | `401 Unauthorized` (no token) |
| Signed in on the phone → pull up at the bottom of the inbox | 15 more messages load |
| Send yourself a test email | Notification has Archive / Delete / Mark Read buttons that work on the Pebble |
| Any route answers `503 Service not configured` | A variable or secret for that route is missing |

## Backups

- Computer: `Documents\Mailflare-backups\Mailflare-backup-2026-12-04-1745.zip` (project, both Worker versions, write-up, checksums)
- GitHub: branch `backup-2026-12-04` (state of `main` before the setup review)
- Cloudflare: Workers → `mailflare-email-relay` → Deployments keeps earlier versions for rollback
