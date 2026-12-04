#!/usr/bin/env sh
# Blocks a commit that looks like it contains a secret. Install once per clone:
#   git config core.hooksPath .githooks
# Checks staged files only. Exit code 1 stops the commit.
set -eu

fail=0
files=$(git diff --cached --name-only --diff-filter=ACM)
[ -z "$files" ] && exit 0

for f in $files; do
  case "$f" in
    *.example|tools/check-secrets.sh|*.woff2|*.png|*.jpg|*.ico) continue ;;
    .dev.vars|*/.dev.vars|.env|*.env|wrangler.toml|*/wrangler.toml)
      echo "Refusing to commit $f (local config/secrets file)"; fail=1; continue ;;
  esac
  if git show ":$f" | grep -nEi \
    -e '(secret|token|password|passwd|api[_-]?key)[A-Za-z0-9_]*["'"'"' ]*[:=]["'"'"' ]*[A-Za-z0-9_+/=-]{16,}' \
    -e '-----BEGIN [A-Z ]*PRIVATE KEY-----' \
    -e 'tk_[A-Za-z0-9]{20,}' \
    -e 'ghp_[A-Za-z0-9]{30,}' \
    -e 'Bearer [A-Za-z0-9._-]{20,}' >/dev/null 2>&1; then
    echo "Possible secret in $f:"
    git show ":$f" | grep -nEi -e '(secret|token|password|passwd|api[_-]?key)' -e 'PRIVATE KEY' -e 'Bearer ' | head -5
    fail=1
  fi
done

if [ "$fail" -ne 0 ]; then
  echo "Commit blocked. Replace secrets with placeholders, or set them with 'wrangler secret put'."
  exit 1
fi
