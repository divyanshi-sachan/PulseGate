import { buildRequests, scenarioSchema } from './catalogue.ts';
import { counterDeltas, scopedSamples, type Sample } from './metrics.ts';
import type { SetManifest } from './manifest.ts';
import type { GatewayReply, SandboxPort } from './sandbox.ts';

export type RequestResult = GatewayReply;

export interface SessionView {
  samples: Sample[];
}

export interface UpstreamView {
  id: string;
  breaker: 'closed' | 'open' | 'half-open';
  consecutiveFailures: number;
  targets: { id: string; state: 'healthy' | 'ejected' | 'probing' }[];
}

export interface SessionHost {
  set: SetManifest;
  sandbox: SandboxPort;
  /** False once the lease behind this session has ended. */
  holdsLease: () => boolean;
  send: (path: string) => Promise<GatewayReply>;
  restarted: () => void;
  nonce: () => string;
}

export class SessionError extends Error {
  readonly code: 'SESSION_EXPIRED' | 'BAD_SCENARIO' | 'DEMO_RESTARTING';
  constructor(code: SessionError['code']) {
    super(code);
    this.code = code;
  }
}

/** One visitor's handle on a leased set. Every operation is refused once the lease is gone. */
export class Session {
  readonly id: string;
  readonly #host: SessionHost;
  readonly #baseline: Sample[];

  constructor(id: string, host: SessionHost, baseline: Sample[]) {
    this.id = id;
    this.#host = host;
    this.#baseline = baseline;
  }

  /** What the visitor may know about their set: its ids, never keys or addresses. */
  get manifest(): SetManifest {
    return this.#host.set;
  }

  #assertLease(): void {
    if (!this.#host.holdsLease()) throw new SessionError('SESSION_EXPIRED');
  }

  async run(input: unknown): Promise<RequestResult[]> {
    const parsed = scenarioSchema.safeParse(input);
    if (!parsed.success) throw new SessionError('BAD_SCENARIO');
    this.#assertLease();
    const { requests, concurrency } = buildRequests(
      this.#host.set,
      parsed.data,
      this.#host.nonce(),
    );
    const results: RequestResult[] = [];
    for (let i = 0; i < requests.length; i += concurrency) {
      this.#assertLease();
      results.push(
        ...(await Promise.all(
          requests.slice(i, i + concurrency).map((request) => this.#host.send(request.path)),
        )),
      );
    }
    return results;
  }

  /** Breaker and replica state of the set's upstreams, without target addresses. */
  async upstreams(): Promise<UpstreamView[]> {
    this.#assertLease();
    const read = await this.#host.sandbox.read(this.#host.set);
    this.#assertLease();
    return read.upstreams.map((u) => ({
      id: u.id,
      breaker: u.breaker.state,
      consecutiveFailures: u.breaker.consecutiveFailures,
      targets: u.targets.map((t) => ({ id: t.id, state: t.state })),
    }));
  }

  async view(): Promise<SessionView> {
    this.#assertLease();
    const current = scopedSamples(await this.#host.sandbox.metricsText(), this.#host.set);
    this.#assertLease();
    const { samples, decreased } = counterDeltas(this.#baseline, current);
    if (decreased) {
      this.#host.restarted();
      throw new SessionError('DEMO_RESTARTING');
    }
    return { samples };
  }
}
