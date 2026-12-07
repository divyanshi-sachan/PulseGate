import type { AddressInfo } from 'node:net';
import { statsResponseSchema, upstreamsResponseSchema } from '@pulsegate/admin-contract';
import { parseConfig } from '@pulsegate/config';
import { afterEach, describe, expect, it } from 'vitest';
import { createGateway } from '../src/index.ts';
import { jsonBody, send, startUpstream } from './harness.ts';

/**
 * Admin read filters (ADR-0058): `stats?routes=` and `upstreams?ids=`. Config is a synthetic 48-set sandbox shape (5 routes,
 * 2 upstreams, 4 targets per set: 240 routes, 96 upstreams) so response sizes are measured at the planned pool size.
 */
const TOKEN = 'b'.repeat(24) + 'admin-filter-token-tests';
const bearer = { authorization: `Bearer ${TOKEN}` };
const SETS = 48;
const KINDS = ['route', 'cache', 'limit', 'retry', 'breaker'] as const;
const setId = (n: number) => `L${String(n % 12)}g${String(Math.floor(n / 12))}`;

const cleanups: (() => Promise<unknown>)[] = [];
afterEach(async () => {
  while (cleanups.length > 0) await cleanups.pop()?.();
});

async function sandboxGateway() {
  const upstream = await startUpstream((_req, res) => {
    res.setHeader('content-type', 'application/json');
    res.end('{"ok":true}');
  });
  cleanups.push(() => upstream.close());
  const upstreams = Array.from({ length: SETS }, (_, n) => [
    {
      id: `${setId(n)}-orders`,
      targets: [0, 1, 2].map((t) => `${upstream.url}/t${String(t)}`),
    },
    { id: `${setId(n)}-flaky`, baseUrl: `${upstream.url}/flaky` },
  ]).flat();
  const routes = Array.from({ length: SETS }, (_, n) =>
    KINDS.map((kind) => ({
      id: `${setId(n)}-${kind}`,
      pathPrefix: `/${setId(n).toLowerCase()}/${kind}`,
      methods: ['GET'],
      upstreamId: `${setId(n)}-${kind === 'breaker' ? 'flaky' : 'orders'}`,
      auth: { required: false },
      rateLimit: { capacity: 1000, refillRatePerSecond: 1000 },
    })),
  ).flat();
  const gateway = createGateway(parseConfig({ upstreams, routes }), {
    logger: false,
    adminToken: TOKEN,
  });
  cleanups.push(() => gateway.close());
  await gateway.public.listen({ host: '127.0.0.1', port: 0 });
  await gateway.admin?.listen({ host: '127.0.0.1', port: 0 });
  return {
    publicPort: (gateway.public.server.address() as AddressInfo).port,
    adminPort: (gateway.admin?.server.address() as AddressInfo).port,
  };
}

const get = (port: number, path: string, headers: Record<string, string> = bearer) =>
  send(port, { path, headers });
const bytes = (body: string) => Buffer.byteLength(body, 'utf8');
const routeIds = (n: number) => KINDS.map((kind) => `${setId(n)}-${kind}`);

describe('admin read filters (ADR-0058)', () => {
  it('leaves unfiltered answers unchanged: every route and upstream, and other query parameters are ignored', async () => {
    const { adminPort } = await sandboxGateway();
    const plain = await get(adminPort, '/admin/api/stats');
    const ignored = await get(adminPort, '/admin/api/stats?unrelated=1&ids=x');
    expect(plain.status).toBe(200);
    const parsed = statsResponseSchema.parse(jsonBody(plain));
    expect(parsed.routes).toHaveLength(SETS * 5);
    expect(statsResponseSchema.parse(jsonBody(ignored)).routes).toHaveLength(SETS * 5);
    const upstreams = upstreamsResponseSchema.parse(
      jsonBody(await get(adminPort, '/admin/api/upstreams?routes=x')),
    );
    expect(upstreams.upstreams).toHaveLength(SETS * 2);
  });

  it('stats?routes= returns exactly the named routes, in configuration order, valid against the contract', async () => {
    const { adminPort } = await sandboxGateway();
    const wanted = [...routeIds(3)].reverse(); // requested in reverse order
    const response = await get(adminPort, `/admin/api/stats?routes=${wanted.join(',')}`);
    expect(response.status).toBe(200);
    const body = statsResponseSchema.parse(jsonBody(response));
    expect(body.routes.map((r) => r.id)).toEqual(routeIds(3));
    expect(body.total).toBeDefined(); // gateway-wide, documented as not the filtered sum
  });

  it('upstreams?ids= returns exactly the named upstreams with their targets', async () => {
    const { adminPort } = await sandboxGateway();
    const ids = [`${setId(7)}-flaky`, `${setId(7)}-orders`];
    const body = upstreamsResponseSchema.parse(
      jsonBody(await get(adminPort, `/admin/api/upstreams?ids=${ids.join(',')}`)),
    );
    expect(body.upstreams.map((u) => u.id)).toEqual([`${setId(7)}-orders`, `${setId(7)}-flaky`]);
    expect(body.upstreams[0]?.targets).toHaveLength(3);
    expect(body.upstreams[1]?.targets).toHaveLength(1);
  });

  it('accepts exactly 16 ids and rejects 17', async () => {
    const { adminPort } = await sandboxGateway();
    const sixteen = Array.from({ length: 16 }, (_, i) => routeIds(Math.floor(i / 5))[i % 5]);
    const ok = await get(adminPort, `/admin/api/stats?routes=${[...new Set(sixteen)].join(',')}`);
    expect(ok.status).toBe(200);
    expect(statsResponseSchema.parse(jsonBody(ok)).routes).toHaveLength(16);
    const seventeen = Array.from({ length: 17 }, (_, i) => routeIds(Math.floor(i / 5))[i % 5]);
    const tooMany = await get(adminPort, `/admin/api/stats?routes=${seventeen.join(',')}`);
    expect(tooMany.status).toBe(400);
  });

  it.each([
    ['unknown id', '/admin/api/stats?routes=no-such-route'],
    ['one unknown among valid ids', `/admin/api/stats?routes=${routeIds(0)[0] ?? ''},nope`],
    ['empty value', '/admin/api/stats?routes='],
    ['empty segment', `/admin/api/stats?routes=${routeIds(0)[0] ?? ''},,${routeIds(0)[1] ?? ''}`],
    ['trailing comma', `/admin/api/stats?routes=${routeIds(0)[0] ?? ''},`],
    ['duplicate id', `/admin/api/stats?routes=${routeIds(0)[0] ?? ''},${routeIds(0)[0] ?? ''}`],
    [
      'repeated parameter',
      `/admin/api/stats?routes=${routeIds(0)[0] ?? ''}&routes=${routeIds(1)[0] ?? ''}`,
    ],
    ['unknown upstream id', '/admin/api/upstreams?ids=no-such-upstream'],
    ['empty upstream ids', '/admin/api/upstreams?ids='],
    ['duplicate upstream id', `/admin/api/upstreams?ids=${setId(0)}-orders,${setId(0)}-orders`],
  ])(
    'answers 400 in the normalized shape for %s, never the unfiltered body',
    async (_name, path) => {
      const { adminPort } = await sandboxGateway();
      const response = await get(adminPort, path);
      expect(response.status).toBe(400);
      const body = jsonBody(response) as {
        error: { code: string; message: string; requestId: string };
      };
      expect(body.error.code).toBe('BAD_REQUEST');
      expect(body.error.requestId).toBeTruthy();
      expect(body.error.message).not.toContain('no-such'); // submitted ids are never echoed
      expect(JSON.stringify(body)).not.toContain('"series"');
    },
  );

  it('buckets= keeps only the newest buckets and leaves the window totals alone', async () => {
    const { adminPort, publicPort } = await sandboxGateway();
    await send(publicPort, { path: `/${setId(0).toLowerCase()}/route/item` });
    const route = routeIds(0)[0] ?? '';
    for (const n of [0, 1]) {
      const stats = statsResponseSchema.parse(
        jsonBody(await get(adminPort, `/admin/api/stats?routes=${route}&buckets=${String(n)}`)),
      );
      expect(stats.total.buckets).toHaveLength(n);
      expect(stats.routes[0]?.series.buckets).toHaveLength(n);
      expect(stats.routes[0]?.series.window.counters.requests).toBe(1);
      const upstreams = upstreamsResponseSchema.parse(
        jsonBody(await get(adminPort, `/admin/api/upstreams?buckets=${String(n)}`)),
      );
      expect(upstreams.upstreams[0]?.series.buckets).toHaveLength(n);
    }
  });

  it.each(['-1', '31', '1.5', '', 'x', '1&buckets=2'])('answers 400 for buckets=%s', async (v) => {
    const { adminPort } = await sandboxGateway();
    expect((await get(adminPort, `/admin/api/stats?buckets=${v}`)).status).toBe(400);
  });

  it('still requires the admin token on filtered requests', async () => {
    const { adminPort } = await sandboxGateway();
    const response = await get(adminPort, `/admin/api/stats?routes=${routeIds(0)[0] ?? ''}`, {});
    expect(response.status).toBe(401);
  });

  it('measured sizes at 48 sets: filtered responses stay far inside the budgets (64 KiB stats, 16 KiB upstreams)', async () => {
    const { adminPort, publicPort } = await sandboxGateway();
    // Give the five routes of set 5 real data so the series are not all zeros.
    for (const kind of KINDS) {
      for (let i = 0; i < 40; i++) {
        await send(publicPort, { path: `/${setId(5).toLowerCase()}/${kind}/item` });
      }
    }
    const statsAll = await get(adminPort, '/admin/api/stats');
    const statsFiltered = await get(adminPort, `/admin/api/stats?routes=${routeIds(5).join(',')}`);
    const upsAll = await get(adminPort, '/admin/api/upstreams');
    const upsFiltered = await get(
      adminPort,
      `/admin/api/upstreams?ids=${setId(5)}-orders,${setId(5)}-flaky`,
    );
    const sizes = {
      statsUnfiltered: bytes(statsAll.body),
      statsFiltered5Routes: bytes(statsFiltered.body),
      upstreamsUnfiltered: bytes(upsAll.body),
      upstreamsFiltered2: bytes(upsFiltered.body),
    };
    console.info('ADMIN_FILTER_SIZES', JSON.stringify(sizes));
    expect(sizes.statsFiltered5Routes).toBeLessThanOrEqual(64 * 1024);
    expect(sizes.upstreamsFiltered2).toBeLessThanOrEqual(16 * 1024);
    expect(sizes.statsFiltered5Routes).toBeLessThan(sizes.statsUnfiltered / 10);
    expect(sizes.upstreamsFiltered2).toBeLessThan(sizes.upstreamsUnfiltered / 10);
  });
});
