import type { AddressInfo } from 'node:net';
import { upstreamsResponseSchema } from '@pulsegate/admin-contract';
import { afterEach, describe, expect, it } from 'vitest';
import { createGateway } from '../src/index.ts';
import { configFor, send, startUpstream } from './harness.ts';

/** The admin API lists every target with its live state (ADR-0051 step d). */
const TOKEN = 'admin-token-for-tests-0123456789abcdef';
const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  while (cleanups.length > 0) await cleanups.pop()?.();
});

describe('admin API targets (ADR-0051)', () => {
  it('shows each target’s state, in-flight count, ejections and the time left of an ejection', async () => {
    const sick = await startUpstream((_req, res) => {
      res.statusCode = 503;
      res.end('down');
    });
    const fine = await startUpstream((_req, res) => res.end('ok'));
    cleanups.push(
      () => sick.close(),
      () => fine.close(),
    );
    const now = 1_000;
    const gateway = createGateway(
      configFor(sick.url, [{}], {
        upstreams: [
          {
            id: 'orders-service',
            targets: [sick.url, fine.url],
            loadBalancing: 'least-connections',
            outlierEjection: { consecutiveFailures: 2, ejectionMs: 30_000 },
          },
        ],
      }),
      { logger: false, adminToken: TOKEN, breakerClock: () => now },
    );
    cleanups.push(async () => {
      await gateway.close();
    });
    await gateway.public.listen({ host: '127.0.0.1', port: 0 });
    await gateway.admin?.listen({ host: '127.0.0.1', port: 0 });
    const publicPort = (gateway.public.server.address() as AddressInfo).port;
    const adminPort = (gateway.admin?.server.address() as AddressInfo).port;

    // Least-connections with equal load alternates, so the sick replica fails twice within four requests.
    for (let i = 0; i < 4; i++) await send(publicPort, { path: '/api/orders/item' });

    const response = await send(adminPort, {
      path: '/admin/api/upstreams',
      headers: { authorization: `Bearer ${TOKEN}` },
    });
    const [orders] = upstreamsResponseSchema.parse(JSON.parse(response.body)).upstreams;
    expect(orders).toMatchObject({ loadBalancing: 'least-connections', activeHealthCheck: false });
    expect(orders?.targets.map((t) => [t.id, t.url, t.state])).toEqual([
      ['t0', sick.url, 'ejected'],
      ['t1', fine.url, 'healthy'],
    ]);
    expect(orders?.targets[0]).toMatchObject({
      ejections: 1,
      ejectedRemainingMs: 30_000,
      inFlight: 0,
    });
    expect(orders?.targets[1]).toMatchObject({ ejections: 0, ejectedRemainingMs: null });
    expect(response.body).not.toMatch(/authorization|password/i);
  });
});
