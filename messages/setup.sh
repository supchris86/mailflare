#!/usr/bin/env bash
# Sets up Messages on the VPS: secrets in .env, the bridge's config and its appservice registration.
# Run once from this folder:  ./setup.sh
# Then:                       docker compose up -d --build
# Safe to run again: it keeps the secrets and settings it made before.
set -euo pipefail
cd "$(dirname "$0")"

SERVER_NAME="${SERVER_NAME:-messages.internal}"   # the Matrix server's name; private, never federated
rand() { head -c 32 /dev/urandom | base64 | tr -d '/+=\n' | cut -c1-40; }

mkdir -p data/continuwuity data/bridge data/api

if [ ! -f .env ]; then
  cat > .env <<ENV
SERVER_NAME=$SERVER_NAME
REGISTRATION_TOKEN=$(rand)
# The double-puppet appservice token: lets messages-api act as each family member's Matrix user, and lets the bridge
# show messages you send from your phone as yours.
AS_TOKEN=$(rand)
DP_HS_TOKEN=$(rand)
PROVISION_SECRET=$(rand)
# Shared with the Worker (Cloudflare: Worker > Settings > Variables and Secrets > MESSAGES_SECRET).
MESSAGES_SECRET=$(rand)
ENV
  chmod 600 .env
  echo "Wrote .env with new secrets."
fi
set -a; . ./.env; set +a

IMAGE=dock.mau.dev/mautrix/gmessages:latest
docker pull -q "$IMAGE" > /dev/null

# 1. The bridge's default config (the image writes it on first run).
if [ ! -f data/bridge/config.yaml ]; then
  docker run --rm -v "$PWD/data/bridge:/data" "$IMAGE" > /dev/null || true
fi

# 2. Our settings, with the yq that ships in the bridge image.
docker run --rm -v "$PWD/data/bridge:/data" --entrypoint yq "$IMAGE" -i e "
  .homeserver.address = \"http://continuwuity:6167\" |
  .homeserver.domain = \"$SERVER_NAME\" |
  .homeserver.software = \"standard\" |
  .homeserver.status_endpoint = \"http://messages-api:8090/bridge-status\" |
  .appservice.address = \"http://gmessages:29336\" |
  .appservice.hostname = \"0.0.0.0\" |
  .appservice.port = 29336 |
  .database.type = \"sqlite3-fk-wal\" |
  .database.uri = \"file:/data/gmessages.db?_txlock=immediate\" |
  .bridge.permissions = {\"$SERVER_NAME\": \"user\"} |
  .provisioning.shared_secret = \"$PROVISION_SECRET\" |
  .provisioning.allow_matrix_auth = false |
  .double_puppet.secrets = {\"$SERVER_NAME\": \"as_token:$AS_TOKEN\"} |
  .encryption.allow = false |
  .backfill.enabled = true |
  .network.initial_chat_sync_count = 50 |
  .network.device_meta.os = \"Mailflare\" |
  .network.device_meta.browser = \"OTHER\" |
  .network.device_meta.type = \"TABLET\" |
  .logging.min_level = \"info\"
" /data/config.yaml

# 3. The appservice registration (the bridge writes it from the config).
if [ ! -f data/bridge/registration.yaml ]; then
  docker run --rm -v "$PWD/data/bridge:/data" "$IMAGE" > /dev/null || true
fi
[ -f data/bridge/registration.yaml ] || { echo "The bridge didn't write registration.yaml. Check: docker run --rm -v \$PWD/data/bridge:/data $IMAGE"; exit 1; }

echo
echo "Ready. Start it with:   docker compose up -d --build"
echo "After the first start, run ./first-run.sh once: it hands messages-api Continuwuity's one-time first-run token."
echo "Give the Worker the same MESSAGES_SECRET: it is in $(pwd)/.env (grep MESSAGES_SECRET .env)."
