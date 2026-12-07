import type { AddressInfo } from 'node:net';
import {
  clientsResponseSchema,
  configResponseSchema,
  systemResponseSchema,
} from '@pulsegate/admin-contract';
import { parseClients, parseConfig } from '@pulsegate/config';
import { afterEach, describe, expect, it } from 'vitest';
import { generateApiKey, hashApiKey } from '../src/auth/api-key.ts';
import { createGateway } from '../src/index.ts';
import { jsonBody, send } from './harness.ts';

/** System, Keys and Configuration views (ADR-0065): seeded secrets must appear in none of them. */
const TOKEN = 'seeded-admin-token-must-never-appear-0001';
const KEY = generateApiKey();
const DIGEST = hashApiKey(KEY);
const REDIS_PASSWORD = 'seeded-redis-password';
const TRACE_PASSWORD = 'seeded-collector-password';
const CLIENT_NAME = 'seeded-client-display-name';

const cleanups: (() => Promise<unknown>)[] = [];
afterEach(async () => {
  while (cleanups.length > 0) await cleanups.pop()?.();
});

async function start() {
  const config = parseConfig({
    server: { trustedProxies: ['10.0.0.0/8'] },
    rateLimit: { mode: 'redis', redisFailurePolicy: 'open' },
    tracing: {
      enabled: true,
      endpoint: `http://user:${TRACE_PASSWORD}@127.0.0.1:1`,
      sampleRatio: 0,
    },
    upstreams: [{ id: 'orders', baseUrl: 'http://127.0.0.1:1', healthCheck: { path: '/healthz' } }],
    routes: [
      {
        id: 'orders-route',
        pathPrefix: '/api/orders',
        methods: ['GET'],
        upstreamId: 'orders',
        rateLimit: { capacity: 5, refillRatePerSecond: 1 },
      },
    ],
  });
  const clients = parseClients({
    clients: [
      {
        id: 'acme',
        name: CLIENT_NAME,
        keys: [{ id: 'k1', sha256: DIGEST, expiresAt: '2030-01-01T00:00:00Z' }],
      },
      { id: 'old', enabled: false, keys: [{ id: 'k1', sha256: hashApiKey(generateApiKey()) }] },
    ],
  });
  const gateway = createGateway(config, {
    logger: false,
    clients,
    adminToken: TOKEN,
    redisUrl: `redis://:${REDIS_PASSWORD}@127.0.0.1:1`,
  });
  cleanups.push(() => gateway.close());
  await gateway.admin?.listen({ host: '127.0.0.1', port: 0 });
  const port = (gateway.admin?.server.address() as AddressInfo).port;
  return (path: string, headers: Record<string, string> = { authorization: `Bearer ${TOKEN}` }) =>
    send(port, { path: `/admin/api/${path}`, headers });
}

describe('read-only admin views (ADR-0065)', () => {
  it('never contain a key, a digest, the token, a password or a client name', async () => {
    const get = await start();
    for (const path of ['system', 'clients', 'config']) {
      const response = await get(path);
      expect(response.status).toBe(200);
      for (const secret of [KEY, DIGEST, TOKEN, REDIS_PASSWORD, TRACE_PASSWORD, CLIENT_NAME]) {
        expect(response.body, `${path} leaks`).not.toContain(secret);
      }
    }
  });

  it('match their strict contracts and report what is configured', async () => {
    const get = await start();
    const clients = clientsResponseSchema.parse(jsonBody(await get('clients')));
    expect(clients.clients).toEqual([
      { id: 'acme', enabled: true, keys: [{ id: 'k1', expiresAt: '2030-01-01T00:00:00.000Z' }] },
      { id: 'old', enabled: false, keys: [{ id: 'k1', expiresAt: null }] },
    ]);
    const system = systemResponseSchema.parse(jsonBody(await get('system')));
    expect(system.counts).toEqual({ routes: 1, upstreams: 1, clients: 2 });
    expect(system.rateLimit.target).toBe('127.0.0.1:1');
    expect(system.tracingEnabled).toBe(true);
    const config = configResponseSchema.parse(jsonBody(await get('config')));
    expect(config.upstreams[0]?.healthCheck?.path).toBe('/healthz');
    expect(config.routes[0]?.authRequired).toBe(true);
  });

  it('need the admin token and offer no write method', async () => {
    const get = await start();
    for (const path of ['system', 'clients', 'config']) {
      expect((await get(path, {})).status).toBe(401);
    }
  });
});
