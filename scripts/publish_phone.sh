#!/usr/bin/env bash
# Sends your atlas to your phone: builds the phone app, puts it on your own free
# Cloudflare account, and uploads the map to private storage there.
#
#   ./scripts/publish_phone.sh              set up, or update the app and the map
#   ./scripts/publish_phone.sh --map-only   just upload the latest map
#   ./scripts/publish_phone.sh --new-passcode   replace the passcode; signs every phone out
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
MAP_FILE="$ROOT_DIR/backend/data/phone/atlas.json.gz"
CONFIG="wrangler.local.jsonc"
MODE="${1:-}"

case "$MODE" in
  ""|--map-only|--new-passcode) ;;
  *) echo "Unknown option: $MODE"; sed -n '2,8p' "$0"; exit 2 ;;
esac

cd "$ROOT_DIR/phone"
wrangler() { npx --no-install wrangler "$@" --config "$CONFIG"; }

set_passcode() {
  local passcode
  passcode="$(openssl rand -hex 12 | sed 's/....../&-/g; s/-$//')"
  printf '%s' "$passcode" | wrangler secret put PHONE_PASSCODE >/dev/null
  echo
  echo "Your phone passcode: $passcode"
  echo "Save it in your password manager. It is not stored on this computer."
  echo
}

if [ "$MODE" != "--map-only" ]; then
  npm ci --no-audit --no-fund
fi
if [ ! -f "$CONFIG" ]; then
  if [ "$MODE" = "--map-only" ]; then
    echo "The phone atlas isn't set up yet. Run ./scripts/publish_phone.sh first."
    exit 1
  fi
  cp wrangler.jsonc "$CONFIG"
fi
# whoami succeeds either way, so read what it says.
if wrangler whoami 2>&1 | grep -qi "not authenticated"; then
  wrangler login
fi

if [ "$MODE" = "--new-passcode" ]; then
  set_passcode
  exit 0
fi

# Make the map first, so a database that isn't running stops us before anything changes online.
FINGERPRINT="$(cd "$ROOT_DIR/backend" && .venv/bin/python -m app.phone_export "$MAP_FILE")"

if [ "$MODE" != "--map-only" ]; then
  npm run build
  wrangler deploy
  if ! wrangler secret list | grep -q PHONE_PASSCODE; then
    set_passcode
  fi
fi

wrangler kv key put atlas.json.gz --path "$MAP_FILE" --binding ATLAS --remote \
  --metadata "{\"etag\":\"$FINGERPRINT\"}"
echo "Your phone will show the new map the next time you open it. It can take a minute to arrive."
