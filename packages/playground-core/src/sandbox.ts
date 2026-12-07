import {
  statsResponseSchema,
  upstreamsResponseSchema,
  type StatsResponse,
  type UpstreamsResponse,
} from '@pulsegate/admin-contract';
import type { SetManifest } from './manifest.ts';

export interface SetRead {
  instanceId: string;
  routes: StatsResponse['routes'];
  upstreams: UpstreamsResponse['upstreams'];
}

export interface GatewayReply {
  status: number;
  /** Allowlisted response headers only. */
  headers: Record<string, string>;
  /** The mock replica that answered, from its JSON echo. */
  service: string | null;
  errorCode: string | null;
  durationMs: number;
}

export interface Replica {
  /** Name the mock reports in its echo. */
  service: string;
  /** The target URL as configured on the gateway. */
  url: string;
}

/** Everything the isolation core needs from the sandbox. Every read throws when it cannot be trusted. */
export interface SandboxPort {
  read(set: SetManifest): Promise<SetRead>;
  metricsText(): Promise<string>;
  send(set: SetManifest, path: string): Promise<GatewayReply>;
  replicaFor(targetUrl: string): Replica | undefined;
  replicaHealthy(replica: Replica): Promise<boolean>;
  /** Requests the mocks have received under this set's path prefix. */
  upstreamCalls(set: SetManifest): Promise<number>;
}

export interface HttpSandboxOptions {
  gatewayUrl: string;
  adminUrl: string;
  operationsUrl: string;
  adminToken: string;
  /** Demo API key per set id. */
  keys: Record<string, string>;
  replicas: readonly Replica[];
  timeoutMs?: number;
}

const HEADERS = [
  'retry-after',
  'x-cache',
  'x-ratelimit-limit',
  'x-ratelimit-remaining',
  'x-ratelimit-reset',
  'x-request-id',
];

export class HttpSandbox implements SandboxPort {
  readonly #options: HttpSandboxOptions;

  constructor(options: HttpSandboxOptions) {
    this.#options = options;
  }

  async #get(url: string, headers: Record<string, string> = {}): Promise<Response> {
    const signal = AbortSignal.timeout(this.#options.timeoutMs ?? 5000);
    const response = await fetch(url, { headers, signal, redirect: 'error' });
    if (!response.ok) throw new Error(`sandbox read failed with status ${String(response.status)}`);
    return response;
  }

  async read(set: SetManifest): Promise<SetRead> {
    const { adminUrl, adminToken } = this.#options;
    const auth = { authorization: `Bearer ${adminToken}` };
    const [stats, upstreams] = await Promise.all([
      this.#get(`${adminUrl}/admin/api/stats?routes=${set.routes.join(',')}&buckets=0`, auth),
      this.#get(`${adminUrl}/admin/api/upstreams?ids=${set.upstreams.join(',')}&buckets=0`, auth),
    ]);
    const parsedStats = statsResponseSchema.parse(await stats.json());
    const parsedUpstreams = upstreamsResponseSchema.parse(await upstreams.json());
    if (parsedStats.instance.id !== parsedUpstreams.instance.id) {
      throw new Error('the gateway changed between two reads');
    }
    return {
      instanceId: parsedStats.instance.id,
      routes: parsedStats.routes,
      upstreams: parsedUpstreams.upstreams,
    };
  }

  async metricsText(): Promise<string> {
    return (await this.#get(`${this.#options.operationsUrl}/metrics`)).text();
  }

  async send(set: SetManifest, path: string): Promise<GatewayReply> {
    const key = this.#options.keys[set.id];
    if (key === undefined) throw new Error('no demo key for set');
    const started = performance.now();
    const response = await fetch(`${this.#options.gatewayUrl}${path}`, {
      headers: { 'x-api-key': key },
      signal: AbortSignal.timeout(this.#options.timeoutMs ?? 5000),
      redirect: 'manual',
    });
    const body = (await response.json().catch(() => null)) as {
      service?: unknown;
      error?: { code?: unknown };
    } | null;
    return {
      status: response.status,
      headers: Object.fromEntries(
        HEADERS.flatMap((name) => {
          const value = response.headers.get(name);
          return value === null ? [] : [[name, value]];
        }),
      ),
      service: typeof body?.service === 'string' ? body.service : null,
      errorCode: typeof body?.error?.code === 'string' ? body.error.code : null,
      durationMs: performance.now() - started,
    };
  }

  replicaFor(targetUrl: string): Replica | undefined {
    return this.#options.replicas.find((r) => new URL(r.url).href === new URL(targetUrl).href);
  }

  async replicaHealthy(replica: Replica): Promise<boolean> {
    try {
      await this.#get(new URL('/healthz', replica.url).href);
      return true;
    } catch {
      return false;
    }
  }

  async upstreamCalls(set: SetManifest): Promise<number> {
    const counts = await Promise.all(
      this.#options.replicas.map(async (replica) => {
        const stats = (await (await this.#get(new URL('/_stats', replica.url).href)).json()) as {
          byPath: Record<string, number>;
        };
        return Object.entries(stats.byPath)
          .filter(([path]) => path.startsWith(`${set.pathPrefix}/`))
          .reduce((sum, [, count]) => sum + count, 0);
      }),
    );
    return counts.reduce((a, b) => a + b, 0);
  }
}
