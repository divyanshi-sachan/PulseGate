#!/usr/bin/env bash
# Local playground: generates the sandbox config (once) and runs docker compose with a fresh admin token.
set -euo pipefail
cd "$(dirname "$0")/.."
if [ ! -f config/sandbox/manifest.sandbox.json ]; then
  node scripts/gen-sandbox-config.ts --sets "${PLAYGROUND_SETS:-12}" --out config/sandbox
fi
ADMIN_TOKEN="${ADMIN_TOKEN:-$(openssl rand -hex 32)}"
export ADMIN_TOKEN
exec docker compose -f docker-compose.playground.yml "$@"
