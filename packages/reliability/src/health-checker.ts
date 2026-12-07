/**
 * Active health checks for the targets of one upstream (ADR-0051).
 *
 * Every `intervalMs` each target gets one probe (never two in flight for the same target, so a slow target can't
 * pile up work). `unhealthyThreshold` failed probes in a row mark a target unhealthy, `healthyThreshold` successes in
 * a row healthy again; the verdict goes to `report`. The probe itself is injected: the gateway supplies one that
 * requests only the configured path of a configured target, never anything derived from a request (SSRF).
 *
 * `tick()` is the whole behavior and is driven by tests directly; `start()` only calls it from an unref'd timer.
 */
export interface HealthCheckerOptions {
  targets: number;
  intervalMs: number;
  unhealthyThreshold: number;
  healthyThreshold: number;
  /** Resolves true for a healthy answer; a rejection counts as a failed probe. */
  probe: (index: number) => Promise<boolean>;
  /** Called only when a target's verdict flips (after hysteresis). */
  report: (index: number, healthy: boolean) => void;
}

interface CheckState {
  verdict: boolean;
  streak: number;
  inFlight: boolean;
}

export class HealthChecker {
  readonly #options: HealthCheckerOptions;
  readonly #states: CheckState[];
  #timer: NodeJS.Timeout | undefined;
  #stopped = false;

  constructor(options: HealthCheckerOptions) {
    this.#options = options;
    this.#states = Array.from({ length: options.targets }, () => ({
      verdict: true,
      streak: 0,
      inFlight: false,
    }));
  }

  start(): void {
    if (this.#timer !== undefined || this.#stopped) return;
    this.#timer = setInterval(() => {
      void this.tick();
    }, this.#options.intervalMs);
    this.#timer.unref();
  }

  stop(): void {
    this.#stopped = true;
    if (this.#timer !== undefined) clearInterval(this.#timer);
    this.#timer = undefined;
  }

  /** Probes every target that has no probe in flight; resolves when those probes have been judged. */
  async tick(): Promise<void> {
    if (this.#stopped) return;
    await Promise.all(this.#states.map((state, index) => this.#check(state, index)));
  }

  async #check(state: CheckState, index: number): Promise<void> {
    if (state.inFlight) return;
    state.inFlight = true;
    let ok: boolean;
    try {
      ok = await this.#options.probe(index);
    } catch {
      ok = false;
    } finally {
      state.inFlight = false;
    }
    if (this.#stopped) return;
    if (ok === state.verdict) {
      state.streak = 0; // the opposing streak is broken
      return;
    }
    state.streak++;
    const needed = ok ? this.#options.healthyThreshold : this.#options.unhealthyThreshold;
    if (state.streak >= needed) {
      state.verdict = ok;
      state.streak = 0;
      this.#options.report(index, ok);
    }
  }
}
