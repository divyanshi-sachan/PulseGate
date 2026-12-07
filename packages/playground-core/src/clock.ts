/** Monotonic time and waiting, injected so cleanup and cooling run under a fake clock in tests. */
export interface Clock {
  /** Called detached, so implementations must not rely on `this`. */
  now: () => number;
  sleep(ms: number): Promise<void>;
}

export const systemClock: Clock = {
  now: () => performance.now(),
  sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
};
