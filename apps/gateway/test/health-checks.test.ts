import { afterEach, describe, expect, it } from 'vitest';
import {
  captureLogs,
  configFor,
  send,
  startGateway,
  startUpstream,
  type MockUpstream,
  type RunningGateway,
} from './harness.ts';

/** Active health checks (ADR-0051): timed probes of a fixed path, hysteresis, no request-derived URLs, stop at shutdown. */
const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  while (cleanups.length > 0) await cleanups.pop()?.();
});

async function replica(health: { status: number; delayMs?: number }) {
  const upstream: MockUpstream = await startUpstream((req, res) => {
    const respond = () => {
      res.statusCode = req.url === '/healthz' ? health.status : 200;
      res.end('ok');
    };
    if (req.url === '/healthz' && health.delayMs !== undefined) setTimeout(respond, health.delayMs);
    else respond();
  });
  cleanups.push(() => upstream.close());
  const checks = () => upstream.requests.filter((r) => r.url === '/healthz').length;
  const traffic = () => upstream.requests.filter((r) => r.url !== '/healthz').length;
  return { upstream, health, checks, traffic };
}

async function gatewayFor(urls: string[], healthCheck: Record<string, unknown> = {}) {
  const logs = captureLogs('warn');
  const gw: RunningGateway = await startGateway(
    configFor(urls[0] ?? '', [{}], {
      upstreams: [
        {
          id: 'orders-service',
          targets: urls,
          healthCheck: {
            path: '/healthz',
            intervalMs: 100,
            timeoutMs: 50,
            unhealthyThreshold: 2,
            healthyThreshold: 2,
            ...healthCheck,
          },
        },
      ],
    }),
    logs.options,
  );
  gw.gateway.startHealthChecks();
  cleanups.push(() => gw.close());
  return { gw, logs };
}

const waitFor = async (check: () => boolean | Promise<boolean>, ms = 5000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await check()) return;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  throw new Error('condition not reached in time');
};
const stateOf = async (gw: RunningGateway, target: string, state: string) => {
  const text = await gw.gateway.metrics.text();
  const line = text
    .split('\n')
    .find(
      (l) =>
        l.startsWith('pulsegate_upstream_target_state{') &&
        l.includes(`target="${target}",state="${state}"`),
    );
  return line?.endsWith(' 1') === true;
};

describe('active health checks (ADR-0051)', () => {
  it('ejects a target whose checks fail before any client request reaches it, and re-admits it after healthy checks', async () => {
    const sick = await replica({ status: 503 });
    const fine = await replica({ status: 200 });
    const { gw } = await gatewayFor([sick, fine].map((r) => r.upstream.url));

    await waitFor(() => stateOf(gw, 't0', 'ejected'));
    for (let i = 0; i < 10; i++)
      expect((await send(gw.port, { path: '/api/orders/item' })).status).toBe(200);
    expect(sick.traffic()).toBe(0); // clients never paid for the sick replica
    expect(fine.traffic()).toBe(10);

    sick.health.status = 200;
    await waitFor(() => stateOf(gw, 't0', 'healthy'));
    const text = await gw.gateway.metrics.text();
    expect(text).toContain(
      'pulsegate_upstream_target_checks_total{upstream="orders-service",target="t0",result="unhealthy"}',
    );
    expect(text).toContain(
      'pulsegate_upstream_target_checks_total{upstream="orders-service",target="t0",result="healthy"}',
    );
  });

  it('needs unhealthyThreshold consecutive failures: a short blip does not eject', async () => {
    const blip = await replica({ status: 503 });
    const fine = await replica({ status: 200 });
    const { gw } = await gatewayFor(
      [blip, fine].map((r) => r.upstream.url),
      { intervalMs: 200, unhealthyThreshold: 3 },
    );
    await waitFor(() => blip.checks() >= 1);
    blip.health.status = 200; // one failed check, then healthy again
    await waitFor(() => blip.checks() >= 6);
    expect(await stateOf(gw, 't0', 'healthy')).toBe(true);
  });

  it('treats a slow check (over timeoutMs) as a failure', async () => {
    const slow = await replica({ status: 200, delayMs: 300 });
    const fine = await replica({ status: 200 });
    const { gw } = await gatewayFor([slow, fine].map((r) => r.upstream.url));
    await waitFor(() => stateOf(gw, 't0', 'ejected'));
  });

  it('probes only the configured path on the configured targets, never a request-derived URL', async () => {
    const a = await replica({ status: 200 });
    const b = await replica({ status: 200 });
    const { gw } = await gatewayFor([a, b].map((r) => r.upstream.url));
    await send(gw.port, { path: '/api/orders/..%2f..%2fadmin?x=1' });
    await waitFor(() => a.checks() >= 2 && b.checks() >= 2);
    const urls = new Set(
      [...a.upstream.requests, ...b.upstream.requests]
        .filter((r) => r.url.startsWith('/healthz'))
        .map((r) => r.url),
    );
    expect([...urls]).toEqual(['/healthz']);
    expect(
      [...a.upstream.requests, ...b.upstream.requests].every((r) => !r.headers.authorization),
    ).toBe(true);
  });

  it('stops probing when the gateway shuts down', async () => {
    const a = await replica({ status: 200 });
    const b = await replica({ status: 200 });
    const { gw } = await gatewayFor([a, b].map((r) => r.upstream.url));
    await waitFor(() => a.checks() >= 2);
    await gw.close();
    // Probes against closed pools would fail without reaching the replica, so count them in the metrics instead.
    const total = async () =>
      (await gw.gateway.metrics.text())
        .split('\n')
        .filter((l) => l.startsWith('pulsegate_upstream_target_checks_total{'))
        .reduce((sum, l) => sum + Number(l.split(' ').at(-1)), 0);
    const after = await total();
    const replicaAfter = a.checks();
    await new Promise((resolve) => setTimeout(resolve, 400));
    expect(await total()).toBe(after);
    expect(a.checks()).toBe(replicaAfter);
  });
});
