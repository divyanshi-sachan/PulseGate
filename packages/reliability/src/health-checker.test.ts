import { describe, expect, it, vi } from 'vitest';
import { HealthChecker } from './health-checker.ts';

function make(
  script: Record<number, boolean[]>,
  opts: { unhealthy?: number; healthy?: number } = {},
) {
  const reports: string[] = [];
  const queues = new Map(Object.entries(script).map(([k, v]) => [Number(k), [...v]]));
  const calls: number[] = [];
  const checker = new HealthChecker({
    targets: 2,
    intervalMs: 1000,
    unhealthyThreshold: opts.unhealthy ?? 2,
    healthyThreshold: opts.healthy ?? 2,
    probe: (i) => {
      calls.push(i);
      const next = queues.get(i)?.shift();
      return next === undefined ? Promise.reject(new Error('no script')) : Promise.resolve(next);
    },
    report: (i, healthy) => reports.push(`${String(i)}:${healthy ? 'up' : 'down'}`),
  });
  return { checker, reports, calls };
}

describe('HealthChecker hysteresis (ADR-0051)', () => {
  it('marks a target down only after unhealthyThreshold failures in a row', async () => {
    const { checker, reports } = make({
      0: [true, false, true, false, false],
      1: [true, true, true, true, true],
    });
    for (let i = 0; i < 4; i++) await checker.tick();
    expect(reports).toEqual([]); // a lone failure was forgotten after a success
    await checker.tick();
    expect(reports).toEqual(['0:down']);
  });

  it('marks it up again only after healthyThreshold successes in a row, and reports each flip once', async () => {
    const { checker, reports } = make({
      0: [false, false, true, false, true, true, true],
      1: [true, true, true, true, true, true, true],
    });
    for (let i = 0; i < 7; i++) await checker.tick();
    expect(reports).toEqual(['0:down', '0:up']);
  });

  it('treats a rejected probe as a failure', async () => {
    const { checker, reports } = make({ 0: [], 1: [true, true] });
    await checker.tick();
    await checker.tick();
    expect(reports).toEqual(['0:down']);
  });

  it('never has two probes in flight for one target', async () => {
    let release: (v: boolean) => void = () => undefined;
    const probe = vi.fn(
      () =>
        new Promise<boolean>((resolve) => {
          release = resolve;
        }),
    );
    const checker = new HealthChecker({
      targets: 1,
      intervalMs: 1000,
      unhealthyThreshold: 1,
      healthyThreshold: 1,
      probe,
      report: () => undefined,
    });
    const first = checker.tick();
    await checker.tick();
    await checker.tick();
    expect(probe).toHaveBeenCalledTimes(1);
    release(true);
    await first;
    void checker.tick();
    expect(probe).toHaveBeenCalledTimes(2);
  });

  it('stops: no probes after stop(), and a late verdict is dropped', async () => {
    const { checker, reports, calls } = make({ 0: [false, false], 1: [true, true] });
    await checker.tick();
    checker.stop();
    await checker.tick();
    expect(calls).toEqual([0, 1]);
    expect(reports).toEqual([]);
  });

  it('start() probes on the interval and stops cleanly', async () => {
    vi.useFakeTimers();
    const { checker, calls } = make({ 0: [true, true], 1: [true, true] });
    checker.start();
    await vi.advanceTimersByTimeAsync(2000);
    checker.stop();
    vi.useRealTimers();
    expect(calls.length).toBeGreaterThanOrEqual(4);
  });
});
