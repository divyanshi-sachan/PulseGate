import { runCleanup, verifyTwice, type CleanupResult, type RetireReason } from './cleanup.ts';
import type { Clock } from './clock.ts';
import type { Manifest, SetManifest } from './manifest.ts';
import { scopedSamples } from './metrics.ts';
import { cleanViolations } from './predicate.ts';
import type { SandboxPort } from './sandbox.ts';
import { Session } from './session.ts';

export type SetState =
  | 'unknown'
  | 'ready'
  | 'leasing'
  | 'leased'
  | 'releasing'
  | 'scrubbing'
  | 'cooling'
  | 'verifying'
  | 'retired';

export type PoolState = 'ok' | 'degraded' | 'exhausted' | 'draining' | 'restarting' | 'unavailable';

export interface PublicPool {
  state: PoolState;
  reason?: 'maintenance' | 'restart' | 'upstream-failure' | 'capacity';
}

export type CapacityCode = 'DEMO_AT_CAPACITY' | 'DEMO_RESTARTING' | 'DEMO_UNAVAILABLE';

export type SessionResult =
  | { ok: true; session: Session }
  | { ok: false; status: 503; code: CapacityCode; retryAfterSeconds: number };

export interface PoolOptions {
  manifest: Manifest;
  sandbox: SandboxPort;
  clock: Clock;
  /** Unguessable, unique ids (sessions, request nonces). */
  randomId: () => string;
  openDurationMs?: number;
  ejectionMs?: number;
  /** Internal events for logs and metrics: set ids and reason codes only. */
  onEvent?: (event: {
    type: 'retired' | 'ready' | 'leased';
    setId: string;
    reason?: string;
  }) => void;
}

interface Entry {
  set: SetManifest;
  state: SetState;
  /** The lease token: the session id holding the set. */
  token: string | undefined;
  inFlight: number;
  lastSettledAt: number;
  readyAt: number | undefined;
}

const GUARD_RETIREMENTS = 3;
const GUARD_WINDOW_MS = 10 * 60_000;
const RECENT_MS = 60 * 60_000;
const VERIFY_PARALLELISM = 8;

/**
 * The lease pool (sections 4b, 4c, 5). There is no fallback to shared state: a visitor gets a freshly verified, exclusively
 * leased set or a capacity answer.
 */
export class PlaygroundPool {
  readonly #options: PoolOptions;
  readonly #entries: Entry[];
  #mode: 'serving' | 'draining' | 'restarting' | 'unavailable' = 'unavailable';
  #modeReason: PublicPool['reason'] = 'restart';
  #retirements: { at: number; reason: RetireReason }[] = [];
  #instanceId: string | undefined;
  #next = 0;
  /** Bumped on restart so cleanups started before it cannot publish their result. */
  #epoch = 0;
  readonly #cleanups = new Set<Promise<void>>();

  constructor(options: PoolOptions) {
    this.#options = options;
    this.#entries = options.manifest.sets.map((set) => ({
      set,
      state: 'unknown',
      token: undefined,
      inFlight: 0,
      lastSettledAt: 0,
      readyAt: undefined,
    }));
  }

  /** Reads every set before any lease is granted (start, BFF restart, gateway restart). */
  async verifyAll(): Promise<void> {
    this.#epoch++;
    this.#mode = 'restarting';
    this.#modeReason = 'restart';
    this.#retirements = [];
    this.#instanceId = undefined;
    for (const entry of this.#entries) {
      Object.assign(entry, { state: 'unknown', token: undefined, readyAt: undefined });
    }
    const queue = [...this.#entries];
    const worker = async () => {
      for (let entry = queue.shift(); entry !== undefined; entry = queue.shift()) {
        const { set } = entry;
        let result: CleanupResult;
        try {
          result = await verifyTwice(set, this.#options.sandbox, this.#options.clock);
          if (result.ready) this.#instanceId = (await this.#options.sandbox.read(set)).instanceId;
        } catch {
          result = { ready: false, reason: 'inconclusive' };
        }
        if (result.ready) entry.state = 'ready';
        else if (result.reason === 'not-clean') void this.#startCleanup(entry);
        else this.#retire(entry, result.reason);
      }
    };
    await Promise.all(Array.from({ length: VERIFY_PARALLELISM }, worker));
    const anyUsable = this.#entries.some((e) => e.state !== 'retired');
    this.#mode = anyUsable ? 'serving' : 'unavailable';
  }

  /** A method, not an inline test: the mode can change across any await. */
  #serving(): boolean {
    return this.#mode === 'serving';
  }

  drain(): void {
    this.#mode = 'draining';
    this.#modeReason = 'maintenance';
  }

  async createSession(): Promise<SessionResult> {
    if (!this.#serving()) return this.#refuse();
    const { sandbox, randomId } = this.#options;
    for (let i = 0; i < this.#entries.length; i++) {
      const entry = this.#entries[(this.#next + i) % this.#entries.length];
      if (entry?.state !== 'ready' || entry.token !== undefined) continue;
      entry.state = 'leasing'; // claimed before the first await: one lease per set
      const epoch = this.#epoch;
      try {
        const read = await sandbox.read(entry.set);
        if (read.instanceId !== this.#instanceId) {
          this.#restarted();
          return this.#refuse();
        }
        if (cleanViolations(entry.set, read).length > 0) {
          this.#retire(entry, 'not-clean');
          continue;
        }
        const baseline = scopedSamples(await sandbox.metricsText(), entry.set);
        if (epoch !== this.#epoch || !this.#serving()) return this.#refuse();
        const id = randomId();
        entry.state = 'leased';
        entry.token = id;
        this.#next = (this.#next + i + 1) % this.#entries.length;
        this.#options.onEvent?.({ type: 'leased', setId: entry.set.id });
        const session = new Session(
          id,
          {
            set: entry.set,
            sandbox,
            holdsLease: () => entry.token === id && entry.state === 'leased',
            send: (path) => this.#send(entry, path),
            restarted: () => {
              this.#restarted();
            },
            nonce: () => randomId(),
          },
          baseline,
        );
        return { ok: true, session };
      } catch {
        this.#retire(entry, 'inconclusive');
      }
    }
    return this.#refuse();
  }

  /** Ends a lease (reset, expiry or leave). Resolves when the set is ready again or retired. */
  release(sessionId: string): Promise<void> {
    const entry = this.#entries.find((e) => e.token === sessionId && e.state === 'leased');
    return entry === undefined ? Promise.resolve() : this.#startCleanup(entry);
  }

  async settled(): Promise<void> {
    while (this.#cleanups.size > 0) await Promise.all(this.#cleanups);
  }

  /** Internal: counts by state, for metrics and tests. Never part of a public response. */
  states(): Record<string, SetState> {
    return Object.fromEntries(this.#entries.map((e) => [e.set.id, e.state]));
  }

  publicState(): PublicPool {
    if (this.#mode !== 'serving') {
      return {
        state: this.#mode,
        ...(this.#modeReason === undefined ? {} : { reason: this.#modeReason }),
      };
    }
    const ready = this.#entries.filter((e) => e.state === 'ready').length;
    if (ready === 0) return { state: 'exhausted', reason: 'capacity' };
    const since = this.#options.clock.now() - RECENT_MS;
    const recent = this.#retirements.some((r) => r.at >= since);
    return { state: ready < this.#entries.length / 4 || recent ? 'degraded' : 'ok' };
  }

  async #send(entry: Entry, path: string) {
    entry.inFlight++;
    try {
      return await this.#options.sandbox.send(entry.set, path);
    } finally {
      entry.inFlight--;
      entry.lastSettledAt = this.#options.clock.now();
    }
  }

  #startCleanup(entry: Entry): Promise<void> {
    const epoch = this.#epoch;
    entry.token = undefined;
    entry.state = 'releasing';
    const { sandbox, clock, openDurationMs = 8000, ejectionMs = 5000 } = this.#options;
    const cleanup = runCleanup({
      set: entry.set,
      sandbox,
      clock,
      openDurationMs,
      ejectionMs,
      inFlight: () => entry.inFlight,
      lastSettledAt: () => entry.lastSettledAt,
      send: (path) => this.#send(entry, path),
      onPhase: (phase, readyAt) => {
        if (epoch !== this.#epoch) return;
        entry.state = phase;
        entry.readyAt = readyAt;
      },
    }).then((result) => {
      this.#cleanups.delete(cleanup);
      if (epoch !== this.#epoch) return;
      entry.readyAt = undefined;
      if (result.ready) {
        entry.state = 'ready';
        this.#options.onEvent?.({ type: 'ready', setId: entry.set.id });
      } else this.#retire(entry, result.reason);
    });
    this.#cleanups.add(cleanup);
    return cleanup;
  }

  /** Terminal until the sandbox is restarted and every set is verified again. */
  #retire(entry: Entry, reason: RetireReason): void {
    entry.state = 'retired';
    entry.token = undefined;
    const now = this.#options.clock.now();
    this.#retirements.push({ at: now, reason });
    this.#options.onEvent?.({ type: 'retired', setId: entry.set.id, reason });
    const upstream = this.#retirements.filter(
      (r) => r.reason === 'upstream' && r.at >= now - GUARD_WINDOW_MS,
    );
    if (upstream.length >= GUARD_RETIREMENTS) {
      this.#mode = 'unavailable';
      this.#modeReason = 'upstream-failure';
    }
  }

  #restarted(): void {
    this.#epoch++;
    this.#mode = 'unavailable';
    this.#modeReason = 'restart';
    for (const entry of this.#entries) {
      Object.assign(entry, { state: 'unknown', token: undefined });
    }
  }

  #refuse(): SessionResult {
    const now = this.#options.clock.now();
    let code: CapacityCode = 'DEMO_AT_CAPACITY';
    if (this.#mode === 'draining' || this.#mode === 'restarting') code = 'DEMO_RESTARTING';
    else if (this.#mode === 'unavailable') code = 'DEMO_UNAVAILABLE';
    const waits = this.#entries.flatMap((e) =>
      e.state === 'cooling' && e.readyAt !== undefined ? [(e.readyAt - now) / 1000] : [],
    );
    const soonest = waits.length === 0 ? 300 : Math.min(...waits);
    return {
      ok: false,
      status: 503,
      code,
      retryAfterSeconds: Math.min(300, Math.max(5, Math.ceil(soonest))),
    };
  }
}
