#!/usr/bin/env bash
# Pool-sizing measurement matrix (docs/product/LIVE_DEMO_ARCHITECTURE.md section 4d, roadmap Milestone 0 item D).
#   scripts/pool-matrix.sh              the real matrix: M in 1 12 24 48, 3 repeats, 5 min idle, 60 s warm-up + 5 min loaded
#   POOL_MATRIX_SETS="1" POOL_MATRIX_REPEATS=1 POOL_MATRIX_IDLE_S=20 POOL_MATRIX_LOAD_S=30 POOL_MATRIX_WARMUP_S=5 scripts/pool-matrix.sh
#                                       a SMOKE run: validates the pipeline, is labelled as such and never yields a verdict
# For every (M, repeat) a fresh stack is started. Raw files: benchmarks/reports/raw/pool-matrix-<runid>/ (git-ignored); the
# report is generated from them only. The stack is always torn down.
set -euo pipefail
cd "$(dirname "$0")/.."

read -r -a SETS <<<"${POOL_MATRIX_SETS:-1 12 24 48}"
REPEATS=${POOL_MATRIX_REPEATS:-3}
IDLE_S=${POOL_MATRIX_IDLE_S:-300}
LOAD_S=${POOL_MATRIX_LOAD_S:-300}
WARMUP_S=${POOL_MATRIX_WARMUP_S:-60}
RPS=${POOL_MATRIX_RPS:-100}
export POOL_MATRIX_SETS="${SETS[*]}" POOL_MATRIX_REPEATS=$REPEATS POOL_MATRIX_IDLE_S=$IDLE_S POOL_MATRIX_LOAD_S=$LOAD_S \
  POOL_MATRIX_WARMUP_S=$WARMUP_S POOL_MATRIX_RPS=$RPS

HOST_LABEL=$(printf '%s' "${BENCH_HOST_LABEL:-local}" | tr -c 'A-Za-z0-9-' '-')
SMOKE=0
if [ "${SETS[*]}" != "1 12 24 48" ] || [ "$REPEATS" -lt 3 ] || [ "$IDLE_S" -lt 300 ] || [ "$LOAD_S" -lt 300 ] ||
  [ "$WARMUP_S" -lt 60 ] || [ "$RPS" -ne 100 ]; then SMOKE=1; fi
RUN_ID="$(date -u +%Y%m%dT%H%M%SZ)-${HOST_LABEL}"
[ "$SMOKE" = 1 ] && RUN_ID="smoke-$RUN_ID"
RUN_DIR="benchmarks/reports/raw/pool-matrix-$RUN_ID"
mkdir -p "$RUN_DIR"

COMPOSE=(docker compose -p pulsegate-pool-matrix -f docker-compose.pool-matrix.yml)
SAMPLER=""
now_ms() { node -e 'console.log(Date.now())'; }
log() { echo "[pool-matrix $(date +%H:%M:%S)] $*"; }

stop_sampler() {
  [ -n "$SAMPLER" ] && kill "$SAMPLER" 2>/dev/null || true
  [ -n "$SAMPLER" ] && wait "$SAMPLER" 2>/dev/null || true
  SAMPLER=""
}
cleanup() {
  stop_sampler
  jobs -p | xargs kill 2>/dev/null || true
  POOL_MATRIX_CONFIG_DIR="${POOL_MATRIX_CONFIG_DIR:-$PWD/$RUN_DIR}" "${COMPOSE[@]}" down -v --remove-orphans >/dev/null 2>&1 || true
}
trap cleanup EXIT

start_sampler() { # container id, output file
  local cid=$1 out=$2
  (while :; do
    t=$(date +%s)
    docker stats --no-stream --format '{{json .}}' "$cid" 2>/dev/null | sed "s/^/{\"t\":$t,\"s\":/; s/\$/}/" >>"$out" || true
  done) &
  SAMPLER=$!
}

if [ "$SMOKE" = 1 ]; then log "SMOKE RUN: pipeline validation only, no verdict will be produced"; fi
node scripts/pool-matrix-meta.ts "$RUN_DIR"
log "run $RUN_ID: sets ${SETS[*]}, repeats $REPEATS, idle ${IDLE_S}s, warm-up ${WARMUP_S}s, loaded ${LOAD_S}s, ${RPS} rps"

for M in "${SETS[@]}"; do
  CONFIG_DIR="$PWD/$RUN_DIR/M$M/config"
  mkdir -p "$CONFIG_DIR"
  node scripts/gen-sandbox-config.ts --sets "$M" --out "$CONFIG_DIR" --seed "pool-matrix-$M" >/dev/null
  export POOL_MATRIX_CONFIG_DIR="$CONFIG_DIR"
  "${COMPOSE[@]}" build gateway mock-1 >/dev/null
  for rep in $(seq 1 "$REPEATS"); do
    REP_DIR="$RUN_DIR/M$M/r$rep"
    mkdir -p "$REP_DIR"
    log "M=$M repeat $rep: fresh stack"
    "${COMPOSE[@]}" down -v --remove-orphans >/dev/null 2>&1 || true
    "${COMPOSE[@]}" up -d --wait mock-1 mock-2 mock-3 mock-flaky >/dev/null

    T_START=$(now_ms)
    "${COMPOSE[@]}" up -d --no-deps gateway >/dev/null
    for _ in $(seq 1 1200); do
      curl -sf http://127.0.0.1:19091/ready >/dev/null 2>&1 && break
      sleep 0.1
    done
    curl -sf http://127.0.0.1:19091/ready >/dev/null || { echo "gateway not ready for M=$M" >&2; exit 1; }
    T_READY=$(now_ms)
    echo "{\"startupMs\": $((T_READY - T_START))}" >"$REP_DIR/startup.json"

    CID=$("${COMPOSE[@]}" ps -q gateway)
    start_sampler "$CID" "$REP_DIR/docker.stats.jsonl"

    log "M=$M repeat $rep: idle ${IDLE_S}s"
    node scripts/pool-matrix-probe.ts --phase idle --duration "$IDLE_S" --manifest "$CONFIG_DIR/manifest.sandbox.json" \
      --out-prefix "$REP_DIR/idle" >/dev/null
    T_IDLE_END=$(now_ms)

    LOADED_SETS=$((M < 12 ? M : 12))
    log "M=$M repeat $rep: loaded (${LOADED_SETS} sets, warm-up ${WARMUP_S}s + ${LOAD_S}s)"
    T_LOAD_START=$(now_ms)
    node scripts/pool-matrix-load.ts --manifest "$CONFIG_DIR/manifest.sandbox.json" --keys "$CONFIG_DIR/sandbox-keys.json" \
      --sets "$LOADED_SETS" --rps "$RPS" --warmup-s "$WARMUP_S" --measure-s "$LOAD_S" --out "$REP_DIR/load.summary.json" \
      >"$REP_DIR/load.log" 2>&1 &
    LOAD_PID=$!
    node scripts/pool-matrix-probe.ts --phase loaded --duration "$((WARMUP_S + LOAD_S))" \
      --unfiltered-at "$((WARMUP_S + LOAD_S / 2))" --manifest "$CONFIG_DIR/manifest.sandbox.json" \
      --out-prefix "$REP_DIR/loaded" >/dev/null
    wait "$LOAD_PID"
    T_LOAD_END=$(now_ms)
    stop_sampler

    echo "{\"startedAt\": $T_START, \"readyAt\": $T_READY, \"idleEndAt\": $T_IDLE_END, \"warmupEndAt\": $((T_LOAD_START + WARMUP_S * 1000)), \"loadEndAt\": $T_LOAD_END}" \
      >"$REP_DIR/phases.json"
    "${COMPOSE[@]}" down -v --remove-orphans >/dev/null 2>&1 || true
  done
done

log "generating the report"
node scripts/pool-matrix-report.ts "$RUN_DIR"
