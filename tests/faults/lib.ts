import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';

/**
 * Helpers for the fault-recovery suite (ADR-0052). Everything is measured with the driver's own monotonic clock.
 * Gates are on correctness or on stated, generous recovery bounds; the recovery times themselves are only recorded.
 */
export const TOXIPROXY = 'http://127.0.0.1:8474';
export const ADMIN_TOKEN = 'pulsegate-faults-admin-token-not-a-secret';

export interface GatewayEndpoints {
  publicUrl: string;
  adminUrl: string;
  opsUrl: string;
}
export const CLOSED: GatewayEndpoints = {
  publicUrl: 'http://127.0.0.1:8080',
  adminUrl: 'http://127.0.0.1:9090',
  opsUrl: 'http://127.0.0.1:9091',
};
export const OPEN: GatewayEndpoints = {
  publicUrl: 'http://127.0.0.1:8081',
  adminUrl: 'http://127.0.0.1:9190',
  opsUrl: 'http://127.0.0.1:9191',
};

export const sleep = (ms: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, ms));

// ---- Toxiproxy ---------------------------------------------------------------------------------------------------

export interface Toxic {
  name: string;
  type: 'latency' | 'timeout' | 'reset_peer' | 'bandwidth' | 'limit_data' | 'slow_close';
  stream?: 'upstream' | 'downstream';
  toxicity?: number;
  attributes: Record<string, number>;
}

async function toxiproxy(path: string, init?: RequestInit): Promise<void> {
  const response = await fetch(`${TOXIPROXY}${path}`, init);
  if (!response.ok)
    throw new Error(`toxiproxy ${path}: ${String(response.status)} ${await response.text()}`);
}

export const addToxic = (proxy: string, toxic: Toxic): Promise<void> =>
  toxiproxy(`/proxies/${proxy}/toxics`, {
    method: 'POST',
    body: JSON.stringify({ stream: 'downstream', toxicity: 1, ...toxic }),
  });
export const removeToxic = (proxy: string, name: string): Promise<void> =>
  toxiproxy(`/proxies/${proxy}/toxics/${name}`, { method: 'DELETE' });
/** Removes every toxic and enables every proxy. */
export const resetToxiproxy = (): Promise<void> => toxiproxy('/reset', { method: 'POST' });

// ---- Gateway views -----------------------------------------------------------------------------------------------

interface AdminTarget {
  id: string;
  state: 'healthy' | 'ejected' | 'probing';
}
interface AdminUpstream {
  id: string;
  targets: AdminTarget[];
  breaker: { state: 'closed' | 'open' | 'half-open' };
}

export async function upstreams(gateway: GatewayEndpoints): Promise<Map<string, AdminUpstream>> {
  const response = await fetch(`${gateway.adminUrl}/admin/api/upstreams`, {
    headers: { authorization: `Bearer ${ADMIN_TOKEN}` },
    signal: AbortSignal.timeout(2000),
  });
  const body = (await response.json()) as { upstreams: AdminUpstream[] };
  return new Map(body.upstreams.map((u) => [u.id, u]));
}

export async function targetState(
  gateway: GatewayEndpoints,
  upstream: string,
  target: string,
): Promise<AdminTarget['state'] | undefined> {
  try {
    return (await upstreams(gateway)).get(upstream)?.targets.find((t) => t.id === target)?.state;
  } catch {
    return undefined;
  }
}

export async function breakerState(
  gateway: GatewayEndpoints,
  upstream: string,
): Promise<'closed' | 'open' | 'half-open' | undefined> {
  try {
    return (await upstreams(gateway)).get(upstream)?.breaker.state;
  } catch {
    return undefined;
  }
}

export async function ready(
  gateway: GatewayEndpoints,
): Promise<{ status: number; body: Record<string, unknown> }> {
  try {
    const response = await fetch(`${gateway.opsUrl}/ready`, { signal: AbortSignal.timeout(2000) });
    return { status: response.status, body: (await response.json()) as Record<string, unknown> };
  } catch {
    return { status: 0, body: {} };
  }
}

export interface Reply {
  status: number;
  headers: Headers;
  service: string | null;
  code: string | null;
  ms: number;
}

/** One GET through a gateway; never throws (status 0 for a transport failure). */
export async function get(gateway: GatewayEndpoints, path: string): Promise<Reply> {
  const started = performance.now();
  try {
    const response = await fetch(`${gateway.publicUrl}${path}`, {
      signal: AbortSignal.timeout(5000),
    });
    const text = await response.text();
    let service: string | null = null;
    let code: string | null = null;
    try {
      const parsed = JSON.parse(text) as { service?: string; error?: { code?: string } };
      service = parsed.service ?? null;
      code = parsed.error?.code ?? null;
    } catch {
      // not JSON: no service, no code
    }
    return {
      status: response.status,
      headers: response.headers,
      service,
      code,
      ms: performance.now() - started,
    };
  } catch {
    return {
      status: 0,
      headers: new Headers(),
      service: null,
      code: null,
      ms: performance.now() - started,
    };
  }
}

// ---- Timing ------------------------------------------------------------------------------------------------------

/** Polls every `cadenceMs` until `check` is true; resolves to the elapsed ms, or undefined after `timeoutMs`. */
export async function until(
  check: () => Promise<boolean>,
  timeoutMs: number,
  cadenceMs = 50,
): Promise<number | undefined> {
  const started = performance.now();
  while (performance.now() - started < timeoutMs) {
    if (await check()) return performance.now() - started;
    await sleep(cadenceMs);
  }
  return undefined;
}

export interface Sample {
  /** ms since the load started */
  at: number;
  path: string;
  status: number;
  service: string | null;
  code: string | null;
  ms: number;
}

/** Constant-rate load against one or more paths; keeps every sample. */
export class Load {
  readonly samples: Sample[] = [];
  readonly #started = performance.now();
  #stopped = false;
  readonly #loops: Promise<void>[];

  constructor(gateway: GatewayEndpoints, paths: readonly string[], rps: number) {
    this.#loops = paths.map((path) => this.#loop(gateway, path, rps));
  }

  now(): number {
    return performance.now() - this.#started;
  }

  async #loop(gateway: GatewayEndpoints, path: string, rps: number): Promise<void> {
    const interval = 1000 / rps;
    const pending = new Set<Promise<void>>();
    let sent = 0;
    while (!this.#stopped) {
      const due = Math.floor(this.now() / interval) + 1;
      while (sent < due) {
        const at = this.now();
        const request = get(gateway, path)
          .then((reply) => {
            this.samples.push({
              at,
              path,
              status: reply.status,
              service: reply.service,
              code: reply.code,
              ms: reply.ms,
            });
          })
          .finally(() => pending.delete(request));
        pending.add(request);
        sent++;
      }
      await sleep(5);
    }
    await Promise.all(pending);
  }

  async stop(): Promise<Sample[]> {
    this.#stopped = true;
    await Promise.all(this.#loops);
    return this.samples;
  }
}

export const errorsIn = (
  samples: readonly Sample[],
  from: number,
  to = Number.POSITIVE_INFINITY,
): Sample[] => samples.filter((s) => s.at >= from && s.at < to && s.status !== 200);

// ---- Results -----------------------------------------------------------------------------------------------------

/** Merges one scenario's measurements into benchmarks/reports/raw/faults-<run>.json (git-ignored). */
export function record(id: string, result: Record<string, unknown>): void {
  const run = process.env['FAULTS_RUN_ID'] ?? 'adhoc';
  const file = `benchmarks/reports/raw/faults-${run}.json`;
  mkdirSync('benchmarks/reports/raw', { recursive: true });
  let all: Record<string, unknown> = {};
  try {
    all = JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>;
  } catch {
    // first scenario of the run
  }
  all[id] = result;
  writeFileSync(file, `${JSON.stringify(all, null, 2)}\n`);
}

/** Back to a known-good state before every scenario: no toxics, all targets healthy, breakers closed, Redis ready. */
export async function settle(): Promise<void> {
  await resetToxiproxy();
  const settled = await until(
    async () => {
      try {
        for (const gateway of [CLOSED, OPEN]) {
          const map = await upstreams(gateway);
          for (const u of map.values()) {
            if (u.breaker.state !== 'closed' || u.targets.some((t) => t.state !== 'healthy'))
              return false;
          }
          const r = await ready(gateway);
          if (r.status !== 200 || r.body['redis'] === 'unavailable') return false;
          const probe = await get(gateway, '/orders/settle');
          if (probe.status !== 200 || probe.headers.get('x-ratelimit-mode') === 'degraded')
            return false;
        }
        return true;
      } catch {
        return false;
      }
    },
    60_000,
    250,
  );
  if (settled === undefined) throw new Error('the stack did not settle to a healthy state');
}
