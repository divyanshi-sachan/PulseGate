#!/usr/bin/env bash
# Fault-recovery suite (ADR-0052): a fresh Docker stack behind Toxiproxy, scenarios T1-T5, always torn down.
# Raw measurements: benchmarks/reports/raw/faults-<timestamp>.json (not committed; recovery times are reported as measured).
set -euo pipefail
cd "$(dirname "$0")/.."

COMPOSE=(docker compose -p pulsegate-faults -f docker-compose.faults.yml)

cleanup() {
  if [ "${FAULTS_KEEP_STACK:-}" != "1" ]; then "${COMPOSE[@]}" down -v --remove-orphans >/dev/null 2>&1 || true; fi
}
trap cleanup EXIT

"${COMPOSE[@]}" down -v --remove-orphans >/dev/null 2>&1 || true
"${COMPOSE[@]}" up -d --build --wait
FAULTS_RUN_ID=$(date -u +%Y%m%dT%H%M%SZ) pnpm exec vitest run --config vitest.faults.config.ts "$@"
