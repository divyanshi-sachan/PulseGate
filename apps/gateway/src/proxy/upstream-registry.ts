import type { UpstreamConfig } from '@pulsegate/config';
import { HealthChecker, TargetSet, type TargetState } from '@pulsegate/reliability';
import { Pool, type Dispatcher } from 'undici';

/** One replica of an upstream: its own validated URL parts and connection pool (ADR-0051). */
export interface RegisteredTarget {
  /** `t0`, `t1`, ... in configuration order; bounded by config, so safe as a metric label. */
  id: string;
  baseUrl: string;
  basePath: string;
  dispatcher: Dispatcher;
}

export interface TargetView {
  id: string;
  url: string;
  state: TargetState;
  inFlight: number;
  consecutiveFailures: number;
  ejections: number;
  ejectedRemainingMs: number | null;
}

export interface RegisteredUpstream {
  config: UpstreamConfig;
  /** In configuration order; `TargetSet` indexes refer to this array. */
  targets: readonly RegisteredTarget[];
  /** Chooses a target per attempt and ejects failing ones (passive outlier detection). */
  selector: TargetSet;
  /** Present only when the upstream configures `healthCheck`. */
  checker?: HealthChecker;
}

export interface UpstreamRegistryOptions {
  /** Max concurrent connections per target (bounded resources, system_design §5). */
  connectionsPerTarget?: number;
  /** Monotonic milliseconds for ejection timing (default `performance.now`); fake in tests. */
  now?: () => number;
  /** Called on every target state change, e.g. for metrics and logs (ADR-0051). */
  onTargetStateChange?: (
    upstreamId: string,
    change: { id: string; from: TargetState; to: TargetState },
  ) => void;
  /** Called after every active health check probe (metrics). */
  onHealthCheck?: (upstreamId: string, targetId: string, healthy: boolean) => void;
}

/** Resolves upstream ids to their validated config, targets and pooled HTTP clients (ADR-0013, ADR-0051). */
export class UpstreamRegistry {
  readonly #upstreams = new Map<string, RegisteredUpstream>();
  readonly #now: () => number;

  constructor(upstreams: readonly UpstreamConfig[], options: UpstreamRegistryOptions = {}) {
    this.#now = options.now ?? (() => performance.now());
    const connections = options.connectionsPerTarget ?? 128;
    for (const config of upstreams) {
      const targets: RegisteredTarget[] = config.targets.map((target) => ({
        id: target.id,
        baseUrl: target.baseUrl,
        basePath: target.basePath,
        dispatcher: new Pool(target.origin, { connections }),
      }));
      const selector = new TargetSet({
        ids: targets.map((target) => target.id),
        algorithm: config.loadBalancing,
        ejection: config.outlierEjection,
        ...(options.now === undefined ? {} : { now: options.now }),
        onStateChange: (change) => {
          options.onTargetStateChange?.(config.id, change);
        },
      });
      const registered: RegisteredUpstream = { config, targets, selector };
      const check = config.healthCheck;
      if (check !== undefined) {
        registered.checker = new HealthChecker({
          targets: targets.length,
          intervalMs: check.intervalMs,
          unhealthyThreshold: check.unhealthyThreshold,
          healthyThreshold: check.healthyThreshold,
          probe: async (index) => {
            const target = targets[index];
            if (target === undefined) return false;
            const healthy = await probeTarget(target, check.path, check.timeoutMs);
            options.onHealthCheck?.(config.id, target.id, healthy);
            return healthy;
          },
          report: (index, healthy) => {
            selector.reportCheck(index, healthy);
          },
        });
      }
      this.#upstreams.set(config.id, registered);
    }
  }

  /** Config validation guarantees every route's upstreamId exists, so a miss is a programming error. */
  getById(id: string): RegisteredUpstream {
    const upstream = this.#upstreams.get(id);
    if (upstream === undefined) throw new Error(`Unknown upstream "${id}"`);
    return upstream;
  }

  all(): readonly RegisteredUpstream[] {
    return [...this.#upstreams.values()];
  }

  /** Current state of every target, for the admin API (no secrets: URLs are the validated config). */
  targetStates(upstreamId: string): TargetView[] {
    const upstream = this.getById(upstreamId);
    const now = this.#now();
    return upstream.selector.snapshot().map((snapshot, index) => ({
      id: snapshot.id,
      url: upstream.targets[index]?.baseUrl ?? '',
      state: snapshot.state,
      inFlight: snapshot.inFlight,
      consecutiveFailures: snapshot.consecutiveFailures,
      ejections: snapshot.ejections,
      ejectedRemainingMs:
        snapshot.ejectedUntilMs === undefined
          ? null
          : Math.max(0, Math.ceil(snapshot.ejectedUntilMs - now)),
    }));
  }

  /** Starts the active health checks of the upstreams that configure them (timers are unref'd). */
  startHealthChecks(): void {
    for (const upstream of this.#upstreams.values()) upstream.checker?.start();
  }

  #stopHealthChecks(): void {
    for (const upstream of this.#upstreams.values()) upstream.checker?.stop();
  }

  /** Waits for in-flight upstream requests to finish, then closes the pools. */
  async close(): Promise<void> {
    this.#stopHealthChecks();
    await Promise.all(this.#dispatchers().map((dispatcher) => dispatcher.close()));
  }

  /** Aborts in-flight upstream requests and closes the pools immediately. */
  async destroy(): Promise<void> {
    this.#stopHealthChecks();
    await Promise.all(this.#dispatchers().map((dispatcher) => dispatcher.destroy()));
  }

  #dispatchers(): Dispatcher[] {
    return [...this.#upstreams.values()].flatMap((upstream) =>
      upstream.targets.map((target) => target.dispatcher),
    );
  }
}

/** GET of the configured check path on one configured target; any 2xx within the timeout is healthy. */
async function probeTarget(
  target: RegisteredTarget,
  path: string,
  timeoutMs: number,
): Promise<boolean> {
  try {
    const response = await target.dispatcher.request({
      method: 'GET',
      path: `${target.basePath}${path}`,
      signal: AbortSignal.timeout(timeoutMs),
      headersTimeout: timeoutMs,
      bodyTimeout: timeoutMs,
    });
    // Release the connection without reading an unbounded body.
    response.body.on('error', () => undefined); // destroying emits an abort error nobody needs
    response.body.destroy();
    return response.statusCode >= 200 && response.statusCode < 300;
  } catch {
    return false;
  }
}
