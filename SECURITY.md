# Security

Everything in this project is **deny by default**: a request that cannot prove who it is gets refused,
and a route whose protection is not configured answers `503` instead of running unprotected.
No setup is unbreakable, but every path into the mail now needs a valid identity or signature.

## What protects each route

| Route | Who may call it | How it is checked | If not configured |
| --- | --- | --- | --- |
| Inbound email | Cloudflare Email Routing | Signed to Mailflare with `INBOUND_WEBHOOK_SECRET` (HMAC-SHA256) | Mail is not relayed (Cloudflare retries) |
| `mail.williamsfyi.com/*` (web app) | Family members | Mailflare's own login, with its 2-factor | Mailflare shows its sign-in page |
| `/load-more` | Signed-in family member | The Worker asks Mailflare (`/api/auth/me`) who owns the `ep_session` login cookie; refused unless Mailflare confirms a family mailbox. Mailbox comes from that login, never from the URL | `401` |
| `/pwa-action` | Signed-in family member, from the app's own pages | Same Mailflare login check + `Origin` must be `https://mail.williamsfyi.com` + POST only | `401` |
| `/mail-action` | ntfy / Pebble buttons | Per-message HMAC signature over action, mailbox, message id and expiry (30 days). Changing any part breaks it | `503` |
| `/open` | Notification links | Same per-message signature. Always redirects to the app's fixed address | Redirect only |
| `/mailflare-sync` | Mailflare's outbound webhook | `SYNC_SECRET` (its own secret), constant-time compare, 64 KB body limit | `503` |
| `/timeline-pins` | Pebble | Per-mailbox token = HMAC(`PINS_SECRET`, mailbox). One token reads one mailbox | `503` |
| `/ai/v1/*` (assistant) | Mailflare's server | `Authorization: Bearer <AI_PROXY_SECRET>` (its own secret, 32+ characters), constant-time compare. Only the allowlisted models run (`@cf/google/gemma-4-26b-a4b-it`, `@cf/qwen/qwen3.8-27b`); only known Chat Completions fields are passed on; 2 MB body limit; nothing about the request is logged | `503` |
| `/sw.js` buttons (push) | Signed-in family member's phone or Pebble | The buttons call `/pwa-action` from Mailflare's service worker, so the same Mailflare login + same-origin checks apply; only `archive` and `delete` (Delete moves to Trash); ids must match `[A-Za-z0-9_-]{1,128}` | Retry notice |
| `/tasks-notes` (page) | Signed-in family member | Mailflare session checked by the Worker (signed-out → Mailflare's login). Strict CSP with a per-request nonce, `connect-src 'self'`, no framing. Data goes only to Mailflare's own Drive API with the person's session; the Worker stores nothing | Redirect to `/login` |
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
2. **Sign-in is Mailflare's own.** Turn on 2-factor for every family account in Mailflare. No Cloudflare Access app is needed
   in front of `mail.williamsfyi.com`; if one exists, remove it (see `docs/cloudflare-setup.md`). The Worker still accepts an
   Access login as a fallback if `ACCESS_TEAM_DOMAIN` and `ACCESS_AUD` are set, but nothing depends on it.
3. **Actions hostname.** Add `actions.williamsfyi.com` as a custom domain for the Worker (see `wrangler.toml.example`).
   Do **not** put it behind Access: ntfy and Mailflare call it. Set `WORKER_ORIGIN = https://actions.williamsfyi.com`.
4. **Secrets.** `npx wrangler secret put` each of: `ACTION_SECRET`, `SYNC_SECRET`, `PINS_SECRET`, `INBOUND_WEBHOOK_SECRET`,
   `NTFY_TOKEN`, `MAILFLARE_JMAP_TOKEN`, `JMAP_TOKEN_SARAH`, `JMAP_TOKEN_OLIVIA`, `JMAP_TOKEN_DOM`, `AI_PROXY_SECRET`.
5. **Mailflare webhook.** Point Mailflare's outbound webhook at `https://actions.williamsfyi.com/mailflare-sync`
   with header `Authorization: Bearer <SYNC_SECRET>` (or `?token=<SYNC_SECRET>` if headers are not supported).
6. **Pebble.** For each person, run `PINS_SECRET=... node tools/make-pins-token.mjs <address>` and put that token in their Pebble app.
7. **ntfy.** Apply `vps/ntfy/server.yml.example` (`auth-default-access: deny-all`) and give each person read-only access to their own topic.
   Rotate `NTFY_TOKEN` while you are there.
8. **Deploy:** `cd worker && npx wrangler deploy`.
9. **Check it:** open `https://mail.williamsfyi.com/load-more` in a private window. It should answer `401 Unauthorized`; signed in to Mailflare on your phone, pull-up should load 20 more.
   Pull up in the app to load more; swipe to archive; tap a notification button.

## Keeping it that way

- **GitHub:** keep the repo private, turn on two-factor authentication, secret scanning and push protection.
  Run `git config core.hooksPath .githooks` once per clone to enable the secret check.
- **Your computer:** turn on BitLocker (Settings → Privacy & security → Device encryption) so the Documents\Mailflare folder is encrypted at rest.
- **Rotate** `ACTION_SECRET`, `SYNC_SECRET`, `PINS_SECRET`, `AI_PROXY_SECRET` and `NTFY_TOKEN` at least yearly, and right away if one might have leaked.
  Rotating `ACTION_SECRET` voids every notification button; rotating `PINS_SECRET` voids every Pebble token.
- **Removing someone's access:** remove their Mailflare account, remove their address from `FAMILY` in `WORKER.js`, delete their JMAP token secret, and revoke their ntfy user.

## Reporting a problem

This is a private family project. If you find a security problem, tell Chris directly; do not open a public issue.

## Mailflare assistant on Workers AI

Mailflare's assistant runs on Cloudflare Workers AI through this Worker's `AI` binding, using `@cf/google/gemma-4-26b-a4b-it` by default (`@cf/qwen/qwen3.8-27b` is also allowed).
Both work on the Workers Free plan. Kimi K2.5/K2.6 were retired by Cloudflare on 20 November 2026.

1. `node tools/new-secrets.mjs`, then `npx wrangler secret put AI_PROXY_SECRET` with the `AI_PROXY_SECRET` value.
2. Make sure `wrangler.toml` has `[ai]` / `binding = "AI"`, then `npx wrangler deploy`.
3. In Mailflare → AI provider: Provider **OpenAI-compatible provider**, template **Custom endpoint**,
   API base URL `https://actions.williamsfyi.com/ai/v1`, API key = the same `AI_PROXY_SECRET`, model `@cf/google/gemma-4-26b-a4b-it` (first in the list = default).

`AI` must be a **Workers AI binding** (Settings → Bindings → Add binding → Workers AI, variable name `AI`), not a secret or
variable called `AI`; the endpoint answers `503 Workers AI binding missing` otherwise.

The model allowlist means a leaked key can only run the allowlisted models, never a more expensive one. Rotate `AI_PROXY_SECRET`
in both places at once if it might have leaked. Usage is billed to the Cloudflare account (10,000 free Neurons a day).
