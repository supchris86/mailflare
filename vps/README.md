# VPS config

Templates for the VPS. Copy each `.example` file to its real name (git-ignored) and fill in your hostnames:

- `Caddyfile.example` → `Caddyfile`: TLS, security headers, the landing page, and the reverse proxy in front of ntfy
- `ntfy/server.yml.example` → `ntfy/server.yml`: ntfy with `auth-default-access: deny-all`
- `pocket-id/.env.example` → `pocket-id/.env`: Pocket ID, for signing in to Mailflare and Post with a passkey (below)

Never commit the real files: they are listed in `.gitignore`, and the pre-commit hook blocks them too.

## Sign in with a passkey (Pocket ID)

[Pocket ID](https://github.com/pocket-id/pocket-id) is a small OpenID Connect provider that only uses passkeys.
Mailflare's single sign-on ([upstream docs](https://github.com/coworkinc/mailflare/blob/main/docs/single-sign-on.md))
talks to it, and Post's apps get it through Sign in with Mailflare: their sign-in page shows **Continue with Pocket ID**.

1. **DNS:** an `A` record for `id` (for example `id.williamsfyi.com`) pointing to the VPS.
2. **Pocket ID:** copy `vps/pocket-id` to `/opt/pocket-id`, then
   `cp .env.example .env`, set `APP_URL` and `ENCRYPTION_KEY` (`openssl rand -base64 32`), and `docker compose up -d`.
3. **Caddy:** add the `id.example.com` block from `Caddyfile.example` with your hostname, then reload Caddy.
4. **Right away**, open `https://id.<domain>/setup`: make the admin account and add your passkey (the first visitor
   becomes the admin).
5. In Pocket ID: **Administration → OIDC Clients → Add OIDC Client**, name it Mailflare, callback URL
   `https://mail.<domain>/api/auth/oidc/callback`. Keep the client ID and secret it shows.
6. **Mailflare:** add to its `.env.docker`, then restart it:
   ```
   COWORKINC_OIDC_ISSUER=https://id.<domain>
   COWORKINC_OIDC_CLIENT_ID=<client ID>
   COWORKINC_OIDC_CLIENT_SECRET=<client secret>
   COWORKINC_OIDC_LABEL=Pocket ID
   ```
7. Sign in to Mailflare with your password, open **Settings → Security → Single sign-on** and link your account.
8. Sign out and try **Continue with Pocket ID**, in Mailflare and in a Post app.

Keep password sign-in on until every account is linked and has a way back in. Mailflare can also hold passkeys of its
own (Settings → Security → Passkeys), which keep working either way.

Backups: `/opt/pocket-id/data` and its `.env` (the encryption key). Updates: `docker compose pull && docker compose up -d`.
