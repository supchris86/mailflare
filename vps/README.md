# VPS config

Templates for the VPS. Copy each `.example` file to its real name (git-ignored) and fill in your hostnames:

- `Caddyfile.example` → `Caddyfile`: TLS, security headers, the landing page, and the reverse proxy in front of ntfy
- `ntfy/server.yml.example` → `ntfy/server.yml`: ntfy with `auth-default-access: deny-all`

Never commit the real files: they are listed in `.gitignore`, and the pre-commit hook blocks them too.
