// SOAK (ADR-0055): a long constant-arrival-rate run on the plain route; scripts/bench.sh scrapes the gateway's /metrics
// every 30 s while it runs, and scripts/linux-aggregate.ts judges heap/RSS drift from those samples.
// Correctness only here: every response is a 200. RATE and SOAK_MINUTES come from the environment.
import http from 'k6/http';
import { check } from 'k6';
import { FIXED_BODY, GATEWAY, options as buildOptions, record, summaryTo } from './lib.js';

const RATE = Number(__ENV.RATE || '100');
const MINUTES = Number(__ENV.SOAK_MINUTES || '1');
const vus = Math.max(20, Math.ceil(RATE / 10));

export const options = buildOptions(
  {
    soak: {
      executor: 'constant-arrival-rate',
      rate: RATE,
      timeUnit: '1s',
      duration: `${String(MINUTES)}m`,
      preAllocatedVUs: vus,
      maxVUs: vus * 10,
      exec: 'hit',
      tags: { phase: 'measure' },
    },
  },
  { checks: ['rate==1'] },
);

export function hit() {
  const res = http.get(`${GATEWAY}/bench/plain/item?${FIXED_BODY}`);
  record(res, { route: 'bench-plain' });
  check(res, { 'status 200': (r) => r.status === 200 });
}

export const handleSummary = summaryTo(__ENV.RUN_NAME || 'soak');
