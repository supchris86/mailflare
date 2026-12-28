#!/usr/bin/env bash
# Once, on a new install: Continuwuity (0.5.5+) accepts only its own one-time registration token, printed to its log,
# until the first account exists. This copies that token into .env as FIRST_RUN_TOKEN and restarts messages-api,
# which then registers its admin and adds the bridge. Nothing to do after that: the token is used up.
set -euo pipefail
cd "$(dirname "$0")"

tok=$(docker compose logs --no-color continuwuity 2>/dev/null \
  | sed 's/\x1b\[[0-9;]*m//g' \
  | grep -oE 'registration token[^A-Za-z0-9]*[A-Za-z0-9]{8,}' \
  | tail -n 1 | grep -oE '[A-Za-z0-9]{8,}$' || true)

if [ -z "$tok" ]; then
  echo "Couldn't find the first-run token in Continuwuity's log."
  echo "Look for it with:   docker compose logs continuwuity | grep -i token"
  echo "Then add it to .env as FIRST_RUN_TOKEN=<token> and run: docker compose up -d --force-recreate messages-api"
  exit 1
fi

if grep -q '^FIRST_RUN_TOKEN=' .env; then
  sed -i "s/^FIRST_RUN_TOKEN=.*/FIRST_RUN_TOKEN=$tok/" .env
else
  echo "FIRST_RUN_TOKEN=$tok" >> .env
fi
echo "Found Continuwuity's first-run token; restarting messages-api with it."
docker compose up -d --force-recreate messages-api
echo "Watch it finish with:   docker compose logs -f messages-api   (wait for \"Ready\")"
