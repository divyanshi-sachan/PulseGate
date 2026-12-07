import { afterEach, describe, expect, it } from 'vitest';
import { cleanViolations, scopedSamples, type Sample, type Session } from '../src/index.ts';
import { ADMIN_TOKEN, must, startSandbox, type Sandbox } from './harness.ts';

/** The nine isolation gates (docs/product/LIVE_DEMO_ARCHITECTURE.md section 11) against a real gateway and mocks. */
let sandbox: Sandbox | undefined;
afterEach(async () => {
  await sandbox?.close();
  sandbox = undefined;
});
async function start(sets: number): Promise<Sandbox> {
  sandbox = await startSandbox(sets);
  return sandbox;
}

const total = (samples: Sample[], name: string, labels: Record<string, string> = {}) =>
  samples
    .filter((s) => s.name === name && Object.entries(labels).every(([k, v]) => s.labels[k] === v))
    .reduce((sum, s) => sum + s.value, 0);
const requests = async (session: Session) =>
  total((await session.view()).samples, 'pulsegate_requests_total');
const release = async (box: Sandbox, session: Session) => {
  await box.pool.release(session.id);
  await box.pool.settled();
};
const upstreamOf = async (box: Sandbox, session: Session, suffix: string) => {
  const read = await box.probe.inner.read(session.manifest);
  const found = read.upstreams.find((u) => u.id.endsWith(suffix));
  if (found === undefined) throw new Error('no upstream');
  return found;
};

describe('G1: 50-cycle reuse', () => {
  it('every new lease of a reused set starts with no trace of the previous one', async () => {
    const box = await start(1);
    for (let cycle = 0; cycle < 50; cycle++) {
      const session = await box.session();
      const read = await box.probe.inner.read(session.manifest);
      expect(cleanViolations(session.manifest, read)).toEqual([]);
      expect(await requests(session)).toBe(0);

      const cache = await session.run({ scenario: 'cache' });
      expect(cache.map((r) => r.headers['x-cache'])).toEqual(['MISS', 'HIT']);
      const burst = await session.run({ scenario: 'rate-limit', count: 10 });
      expect(burst.filter((r) => r.status === 200)).toHaveLength(10);
      await session.run({ scenario: 'routing', count: 1 + (cycle % 5) });
      const [retried] = await session.run({
        scenario: 'retry',
        variant: cycle % 2 === 0 ? 'recover' : 'exhaust',
      });
      expect(retried?.status).toBe(cycle % 2 === 0 ? 200 : 503);
      expect(await requests(session)).toBe(14 + (cycle % 5));

      // Rotate how the set is left: breaker open, closed with failures, clean, or with an ejected replica.
      if (cycle % 4 === 0) await session.run({ scenario: 'breaker', count: 8 });
      if (cycle % 4 === 1) await session.run({ scenario: 'breaker', count: 2 });
      if (cycle % 12 === 3) {
        await box.down(0);
        await session.run({ scenario: 'routing', count: 5 });
        await session.run({ scenario: 'routing', count: 5 });
        const orders = await upstreamOf(box, session, '-orders');
        expect(orders.targets.some((t) => t.state === 'ejected')).toBe(true);
        await box.up(0);
      }
      await release(box, session);
      expect(box.pool.states()).toEqual({ L1g1: 'ready' });
    }
  }, 120_000);
});

describe('G2: concurrent sessions', () => {
  it('each of 12 sessions sees exactly its own requests', async () => {
    const box = await start(12);
    const sessions = [];
    for (let i = 0; i < 12; i++) sessions.push(await box.session());
    const sent = await Promise.all(
      sessions.map(async (session, i) => {
        const results = [
          ...(await session.run({ scenario: 'routing', count: 1 + (i % 5) })),
          ...(await session.run({ scenario: 'cache' })),
          ...(await session.run({ scenario: 'rate-limit', count: 5 + i })),
          ...(await session.run({ scenario: 'retry', variant: 'recover' })),
          ...(await session.run({ scenario: 'breaker', count: 1 + (i % 8) })),
        ];
        return results.length;
      }),
    );
    let gatewayTotal = 0;
    for (const [i, session] of sessions.entries()) {
      const { samples } = await session.view();
      expect(total(samples, 'pulsegate_requests_total')).toBe(sent[i]);
      gatewayTotal += sent[i] ?? 0;
      const ids = [...session.manifest.routes, ...session.manifest.upstreams];
      for (const sample of samples) {
        for (const label of [sample.labels['route'], sample.labels['upstream']]) {
          if (label !== undefined) expect(ids).toContain(label);
        }
      }
    }
    const text = await box.probe.inner.metricsText();
    const all = box.manifest.sets.flatMap((set) => scopedSamples(text, set));
    expect(total(all, 'pulsegate_requests_total')).toBe(gatewayTotal);
  }, 60_000);
});

describe('G3: dirty-set refusal', () => {
  type Read = Awaited<ReturnType<Sandbox['probe']['read']>>;
  const route = (read: Read) => must(read.routes[0]);
  const target = (read: Read) => must(read.upstreams[0]?.targets[0]);
  const breaker = (read: Read) => must(read.upstreams[1]?.breaker);
  const dirt: [string, (read: Read) => void][] = [
    ['two consecutive failures', (r) => (breaker(r).consecutiveFailures = 2)],
    ['an open breaker', (r) => (breaker(r).state = 'open')],
    [
      'a half-open probe in flight',
      (r) => Object.assign(breaker(r), { state: 'half-open', halfOpenInFlight: 1 }),
    ],
    ['an ejected target', (r) => (target(r).state = 'ejected')],
    ['a probing target', (r) => (target(r).state = 'probing')],
    ['a non-empty window', (r) => (route(r).series.window.counters.requests = 1)],
    ['a missing id', (r) => r.routes.pop()],
    ['an extra id', (r) => r.routes.push({ ...route(r), id: 'other' })],
  ];

  it.each(dirt)('refuses to lease a set with %s and retires it', async (_name, soil) => {
    const box = await start(1);
    box.probe.onRead = async (set) => {
      const read = await box.probe.inner.read(set);
      soil(read);
      return read;
    };
    const result = await box.pool.createSession();
    expect(result.ok).toBe(false);
    expect(box.pool.states()).toEqual({ L1g1: 'retired' });
  });

  it.each([
    ['an unreachable admin API', () => Promise.reject(new Error('ECONNREFUSED'))],
    ['a timed-out read', () => Promise.reject(new DOMException('timed out', 'TimeoutError'))],
  ])('retires on %s', async (_name, fail) => {
    const box = await start(1);
    box.probe.onRead = fail;
    expect((await box.pool.createSession()).ok).toBe(false);
    expect(box.pool.states()).toEqual({ L1g1: 'retired' });
  });

  it('retires a set whose two verification reads disagree, or that is dirty on either', async () => {
    for (const change of [
      (r: Read) => (target(r).ejections += 1),
      (r: Read) => (breaker(r).consecutiveFailures = 1),
    ]) {
      const box = await start(1);
      const session = await box.session();
      let verifying = false;
      let seen = 0;
      box.probe.onRead = async (set) => {
        const read = await box.probe.inner.read(set);
        if (verifying && ++seen === 2) change(read);
        return read;
      };
      const sleep = box.clock.sleep.bind(box.clock);
      box.clock.sleep = async (ms) => {
        await sleep(ms);
        if (ms > 60_000) verifying = true;
      };
      await release(box, session);
      expect(box.pool.states()).toEqual({ L1g1: 'retired' });
      await box.close();
      sandbox = undefined;
    }
  });

  it('a stale lease token can do nothing, and a set is never leased twice', async () => {
    const box = await start(1);
    const first = await box.session();
    expect((await box.pool.createSession()).ok).toBe(false);
    await release(box, first);
    const second = await box.session();
    await expect(first.run({ scenario: 'cache' })).rejects.toThrow('SESSION_EXPIRED');
    await expect(first.view()).rejects.toThrow('SESSION_EXPIRED');
    expect(second.id).not.toBe(first.id);
    await box.pool.release(first.id);
    expect(box.pool.states()).toEqual({ L1g1: 'leased' });
  });

  it('two simultaneous requests for the last set get one lease', async () => {
    const box = await start(1);
    const results = await Promise.all([box.pool.createSession(), box.pool.createSession()]);
    expect(results.filter((r) => r.ok)).toHaveLength(1);
  });
});

describe('G4: filter correctness', () => {
  it('drops foreign, missing and fallback labels and unscoped families', async () => {
    const box = await start(2);
    const [mine, other] = box.manifest.sets;
    if (mine === undefined || other === undefined) throw new Error('two sets');
    const text = [
      `pulsegate_requests_total{route="${mine.routes[0] ?? ''}",code="none"} 3`,
      `pulsegate_requests_total{route="${other.routes[0] ?? ''}",code="none"} 4`,
      'pulsegate_requests_total{route="unmatched",code="none"} 5',
      'pulsegate_active_requests 6',
      'pulsegate_retries_total{reason="x"} 11',
      'pulsegate_cache_evictions_total{reason="expired"} 7',
      `pulsegate_upstream_target_requests_total{upstream="${other.upstreams[0] ?? ''}",target="t0"} 8`,
      `pulsegate_upstream_target_requests_total{upstream="${mine.upstreams[1] ?? ''}",target="t2"} 9`,
      'pulsegate_upstream_requests_total{upstream="unknown",outcome="success"} 10',
    ].join('\n');
    expect(scopedSamples(text, mine).map((s) => s.value)).toEqual([3]);
    const read = await box.probe.inner.read(mine);
    expect(read.routes.map((r) => r.id).sort()).toEqual([...mine.routes].sort());
    expect(read.upstreams.map((u) => u.id).sort()).toEqual([...mine.upstreams].sort());
    await expect(box.probe.inner.read({ ...mine, routes: ['nope'] })).rejects.toThrow('400');
    const many = box.manifest.sets.flatMap((s) => [...s.routes, ...s.routes]).slice(0, 17);
    await expect(box.probe.inner.read({ ...mine, routes: many })).rejects.toThrow('400');
  });
});

describe('G5: no secrets', () => {
  it('no token, key, digest or internal address appears in anything the core hands out', async () => {
    const box = await start(1);
    const session = await box.session();
    const out: unknown[] = [session.id, session.manifest, box.pool.publicState()];
    out.push(await session.run({ scenario: 'cache' }));
    out.push(await session.run({ scenario: 'breaker', count: 8 }));
    out.push(await session.view());
    out.push(await box.pool.createSession());
    await session.run({ bad: ADMIN_TOKEN }).catch((e: unknown) => out.push(String(e)));
    await release(box, session);
    out.push(box.events, box.pool.publicState());
    const text = JSON.stringify(out);
    const digests = [...box.clientsYaml.matchAll(/sha256: '([0-9a-f]+)'/g)].map((m) => m[1] ?? '');
    expect(digests.length).toBeGreaterThan(0);
    for (const secret of [ADMIN_TOKEN, ...Object.values(box.keys), ...digests, '127.0.0.1']) {
      expect(text).not.toContain(secret);
    }
    for (const port of box.addresses) expect(text).not.toContain(`:${port}`);
  });
});

describe('G6: closed catalogue', () => {
  it('only catalogue requests reach the gateway; everything else is rejected first', async () => {
    const box = await start(1);
    const session = await box.session();
    const hostile: unknown[] = [
      null,
      'cache',
      [],
      { scenario: 'proxy' },
      { scenario: 'cache', path: '/admin' },
      { scenario: 'cache', headers: { host: 'evil' } },
      { scenario: 'routing', count: 6 },
      { scenario: 'routing', count: -1 },
      { scenario: 'routing', count: 1.5 },
      { scenario: 'routing', count: '1' },
      { scenario: 'rate-limit', count: 31 },
      { scenario: 'breaker', count: 1e9 },
      { scenario: 'retry', variant: 'recover&_delay=60000' },
      { scenario: 'cache', __proto__x: 'x'.repeat(100_000) },
      JSON.parse('{"scenario":"cache","__proto__":{"count":1}}'),
    ];
    for (const input of hostile) {
      await expect(session.run(input)).rejects.toThrow('BAD_SCENARIO');
    }
    expect(box.probe.sent).toEqual([]);
    for (const scenario of [
      { scenario: 'routing', count: 2 },
      { scenario: 'cache' },
      { scenario: 'rate-limit', count: 3 },
      { scenario: 'retry', variant: 'exhaust' },
      { scenario: 'breaker', count: 2 },
    ]) {
      await session.run(scenario);
    }
    const allowed =
      /^\/l1g1\/(route|cache|limit|retry|breaker)\/item-id-\d+(\?_failTimes=[23]&_key=id-\d+|\?_status=503)?$/;
    expect(box.probe.sent).toHaveLength(2 + 2 + 3 + 1 + 2);
    for (const { path } of box.probe.sent) expect(path).toMatch(allowed);
  });
});

describe('G7: Prometheus counter isolation', () => {
  it('concurrent sessions of different sizes read exactly their own deltas', async () => {
    const box = await start(2);
    const a = await box.session();
    const b = await box.session();
    await Promise.all([
      (async () => {
        await a.run({ scenario: 'cache' });
        await a.run({ scenario: 'routing', count: 5 });
      })(),
      (async () => {
        await b.run({ scenario: 'rate-limit', count: 14 });
        await b.run({ scenario: 'cache' });
        // Before the breaker scenario: both use the flaky upstream, so an open breaker would reject the retry.
        await b.run({ scenario: 'retry', variant: 'recover' });
        await b.run({ scenario: 'breaker', count: 8 });
      })(),
    ]);
    const [first, second] = [(await a.view()).samples, (await b.view()).samples];
    const count = (s: Sample[], name: string, labels?: Record<string, string>) =>
      total(s, name, labels);
    expect(count(first, 'pulsegate_requests_total')).toBe(7);
    expect(count(second, 'pulsegate_requests_total')).toBe(25);
    expect(count(first, 'pulsegate_cache_requests_total', { result: 'hit' })).toBe(1);
    expect(count(second, 'pulsegate_rate_limit_decisions_total', { decision: 'rejected' })).toBe(4);
    expect(count(first, 'pulsegate_retries_total')).toBe(0);
    expect(count(second, 'pulsegate_retries_total')).toBe(2);
    expect(count(second, 'pulsegate_requests_total', { code: 'CIRCUIT_OPEN' })).toBe(3);
    expect(count(first, 'pulsegate_requests_total', { code: 'CIRCUIT_OPEN' })).toBe(0);
    for (const sample of [...first, ...second]) {
      expect(sample.name).not.toMatch(
        /active_requests|cache_entries|cache_bytes|evictions|nodejs|process/,
      );
      expect(sample.labels['route']).not.toBe('unmatched');
    }
    await a.run({ scenario: 'routing', count: 3 });
    expect(count((await b.view()).samples, 'pulsegate_requests_total')).toBe(25);
  });

  it('ends the session when a counter goes backwards (restart)', async () => {
    const box = await start(1);
    const warm = await box.session();
    await warm.run({ scenario: 'cache' });
    await release(box, warm);
    const session = await box.session();
    await box.restartGateway();
    await expect(session.view()).rejects.toThrow(/DEMO_RESTARTING/);
    expect(box.pool.publicState()).toEqual({ state: 'unavailable', reason: 'restart' });
  });
});

describe('G8: breaker cleanup', () => {
  const scrubs = (box: Sandbox, from: number) => box.probe.sent.slice(from);

  it('sends nothing to an open breaker before openDurationMs + 1 s', async () => {
    const box = await start(1);
    const session = await box.session();
    await session.run({ scenario: 'breaker', count: 8 });
    expect((await upstreamOf(box, session, '-flaky')).breaker.state).toBe('open');
    const from = box.probe.sent.length;
    const releasedAt = box.clock.now();
    await release(box, session);
    const flaky = scrubs(box, from).filter((s) => s.path.includes('/breaker/'));
    expect(flaky).toHaveLength(1);
    expect((flaky[0]?.at ?? 0) - releasedAt).toBeGreaterThanOrEqual(9000);
    expect(box.pool.states()).toEqual({ L1g1: 'ready' });
  });

  it('sends exactly one scrub to a closed breaker with failures, and one per replica to the pool', async () => {
    const box = await start(1);
    const session = await box.session();
    await session.run({ scenario: 'breaker', count: 2 });
    const from = box.probe.sent.length;
    await release(box, session);
    const sent = scrubs(box, from).map((s) => s.path);
    expect(sent.filter((p) => p.includes('/breaker/'))).toHaveLength(1);
    expect(sent.filter((p) => p.includes('/route/'))).toHaveLength(3);
  });

  it('waits out a half-open probe in flight before sending', async () => {
    const box = await start(1);
    const session = await box.session();
    await session.run({ scenario: 'breaker', count: 8 });
    box.clock.advance(8001);
    const probe = box.probe.inner.send(
      session.manifest,
      `${session.manifest.pathPrefix}/breaker/p?_delay=10`,
    );
    await new Promise((resolve) => setTimeout(resolve, 3));
    await release(box, session);
    expect((await probe).status).toBe(200);
    expect(box.pool.states()).toEqual({ L1g1: 'ready' });
  });

  it.each([
    ['the mock is down', (box: Sandbox) => box.down(3)],
    [
      'every scrub answers 5xx',
      (box: Sandbox) => {
        box.probe.onSend = (set, path) =>
          path.endsWith('/scrub') ? box.probe.inner.send(set, `${path}?_status=503`) : undefined;
        return Promise.resolve();
      },
    ],
    [
      'a read times out',
      (box: Sandbox) => {
        box.probe.onRead = () => Promise.reject(new Error('timed out'));
        return Promise.resolve();
      },
    ],
  ])('retires the set when %s', async (_name, breakIt) => {
    const box = await start(1);
    const session = await box.session();
    await session.run({ scenario: 'breaker', count: 2 });
    await breakIt(box);
    await release(box, session);
    expect(box.pool.states()).toEqual({ L1g1: 'retired' });
  });

  it('retires a set whose ejected replica never comes back', async () => {
    const box = await start(1);
    const session = await box.session();
    await box.down(1);
    await session.run({ scenario: 'routing', count: 5 });
    await session.run({ scenario: 'routing', count: 5 });
    await release(box, session);
    expect(box.pool.states()).toEqual({ L1g1: 'retired' });
  });
});

describe('G9: pool exhaustion and recovery', () => {
  const refusal = async (box: Sandbox) => {
    const result = await box.pool.createSession();
    if (result.ok) throw new Error('expected a refusal');
    return result;
  };

  it('answers 503 with a bounded retry and touches no set when none is ready', async () => {
    const box = await start(3);
    const sessions = [await box.session(), await box.session(), await box.session()];
    const reads = box.probe.reads;
    const full = await refusal(box);
    expect(full).toMatchObject({ status: 503, code: 'DEMO_AT_CAPACITY', retryAfterSeconds: 300 });
    expect(box.probe.reads).toBe(reads);
    expect(box.pool.publicState()).toEqual({ state: 'exhausted', reason: 'capacity' });

    const wake = box.clock.hold();
    const cleaning = box.pool.release(sessions[0]?.id ?? '');
    while (box.pool.states()['L1g1'] !== 'cooling') {
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    const cooling = await refusal(box);
    expect(cooling.retryAfterSeconds).toBeGreaterThanOrEqual(5);
    expect(cooling.retryAfterSeconds).toBeLessThanOrEqual(300);
    wake();
    await cleaning;
    expect(box.pool.publicState().state).toBe('ok');
  });

  it('stops leasing after three upstream retirements and recovers after a restart', async () => {
    const box = await start(4);
    const sessions = [await box.session(), await box.session(), await box.session()];
    for (const session of sessions) await session.run({ scenario: 'breaker', count: 2 });
    await box.down(3);
    for (const session of sessions) await release(box, session);
    expect(box.pool.publicState()).toEqual({ state: 'unavailable', reason: 'upstream-failure' });
    expect((await refusal(box)).code).toBe('DEMO_UNAVAILABLE');
    await box.up(3);
    expect((await refusal(box)).code).toBe('DEMO_UNAVAILABLE');
    await box.restartGateway();
    await box.pool.verifyAll();
    expect(box.pool.publicState()).toEqual({ state: 'ok' });
    expect(Object.values(box.pool.states())).toEqual(['ready', 'ready', 'ready', 'ready']);
  });

  it('refuses while draining and never names counts or ids', async () => {
    const box = await start(2);
    box.pool.drain();
    expect((await refusal(box)).code).toBe('DEMO_RESTARTING');
    expect(box.pool.publicState()).toEqual({ state: 'draining', reason: 'maintenance' });
  });
});
