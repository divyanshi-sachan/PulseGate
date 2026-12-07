#!/usr/bin/env bash
# Replica failover test (ADR-0051): 200 rps of GETs through the gateway, one of three replicas is killed mid-run.
# Starts a fresh Docker stack and always tears it down (compose down -v), also on failure or Ctrl-C.
# Raw results: benchmarks/reports/raw/failover-<timestamp>.json (not committed; numbers are reported as measured).
set -euo pipefail
cd "$(dirname "$0")/.."

export FAILOVER_COMPOSE_PROJECT=pulsegate-failover
COMPOSE=(docker compose -p "$FAILOVER_COMPOSE_PROJECT" -f docker-compose.replicas.yml)

cleanup() {
  if [ "${FAILOVER_KEEP_STACK:-}" != "1" ]; then "${COMPOSE[@]}" down -v --remove-orphans >/dev/null 2>&1 || true; fi
}
trap cleanup EXIT

"${COMPOSE[@]}" down -v --remove-orphans >/dev/null 2>&1 || true
"${COMPOSE[@]}" up -d --build --wait
node scripts/failover-driver.ts "$@"
