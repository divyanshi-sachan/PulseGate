import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseConfig } from '@pulsegate/config';
import { afterEach, describe, expect, it } from 'vitest';
import { API_KEY_PATTERN, hashApiKey } from '../../../apps/gateway/src/auth/api-key.ts';
import { createGateway } from '../../../apps/gateway/src/index.ts';
import { run } from '../src/index.ts';

const TOKEN = 'seeded-cli-admin-token-must-never-appear';
const cleanups: (() => Promise<unknown>)[] = [];
afterEach(async () => {
  while (cleanups.length > 0) await cleanups.pop()?.();
});

async function cli(args: string[], env: Record<string, string> = {}) {
  const out: string[] = [];
  const err: string[] = [];
  const code = await run(args, { out: (l) => out.push(l), err: (l) => err.push(l), env });
  return { code, out: out.join('\n'), err: err.join('\n') };
}

describe('pulsegate CLI', () => {
  it('init writes files that validate, never overwrites, and prints a key matching the digest', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'cli-'));
    const first = await cli(['init', '--dir', dir]);
    expect(first.code).toBe(0);
    const key = /pg_[A-Za-z0-9_-]{43}/.exec(first.out)?.[0] ?? '';
    expect(key).toMatch(API_KEY_PATTERN);
    const clients = readFileSync(join(dir, 'clients.yaml'), 'utf8');
    expect(clients).toContain(hashApiKey(key));
    expect(clients).not.toContain(key);
    const valid = await cli([
      'validate',
      join(dir, 'routes.yaml'),
      '--clients',
      join(dir, 'clients.yaml'),
    ]);
    expect(valid).toMatchObject({ code: 0, out: 'OK: 1 routes, 1 upstreams' });
    expect((await cli(['init', '--dir', dir])).code).toBe(1);
    expect(readFileSync(join(dir, 'clients.yaml'), 'utf8')).toBe(clients);
  });

  it('validate reports problems with their paths', async () => {
    const path = join(mkdtempSync(join(tmpdir(), 'cli-')), 'bad.yaml');
    writeFileSync(path, 'upstreams: []\nroutes: []\n');
    const result = await cli(['validate', path]);
    expect(result.code).toBe(1);
    expect(result.err).toContain('upstreams');
  });

  it('prints usage and exits 0 for help, and exits 2 for an unknown command', async () => {
    const help = await cli(['--help']);
    expect(help.code).toBe(0);
    expect(help.out).toContain('Usage: pulsegate');
    expect((await cli(['nope'])).code).toBe(2);
  });

  it('validate says a missing file was not found', async () => {
    const result = await cli(['validate', '/nonexistent']);
    expect(result.code).toBe(1);
    expect(result.err).toContain('file not found');
    expect(result.err).not.toContain('extension');
  });

  it('explain looks codes up case-insensitively', async () => {
    const lower = await cli(['explain', 'circuit_open']);
    expect(lower.code).toBe(0);
    expect(lower.out).toBe((await cli(['explain', 'CIRCUIT_OPEN'])).out);
  });

  it('explain knows registry codes and rejects others, including prototype names', async () => {
    expect((await cli(['explain', 'CIRCUIT_OPEN'])).out).toContain('HTTP 503');
    expect((await cli(['explain', 'constructor'])).code).toBe(1);
    expect((await cli(['nonsense'])).code).toBe(2);
  });

  it('status and routes read a real gateway and never print the token', async () => {
    const gateway = createGateway(
      parseConfig({
        upstreams: [{ id: 'orders', baseUrl: 'http://127.0.0.1:1' }],
        routes: [
          {
            id: 'orders-route',
            pathPrefix: '/api/orders',
            methods: ['GET'],
            upstreamId: 'orders',
            auth: { required: false },
            rateLimit: { capacity: 1, refillRatePerSecond: 1 },
          },
        ],
      }),
      { logger: false, adminToken: TOKEN },
    );
    cleanups.push(() => gateway.close());
    await gateway.admin?.listen({ host: '127.0.0.1', port: 0 });
    const port = (gateway.admin?.server.address() as AddressInfo).port;
    const env = {
      PULSEGATE_ADMIN_URL: `http://127.0.0.1:${String(port)}`,
      PULSEGATE_ADMIN_TOKEN: TOKEN,
    };
    const status = await cli(['status'], env);
    expect(status.out).toContain('orders: breaker closed, 1/1 targets healthy');
    expect((await cli(['routes'], env)).out).toContain('/api/orders -> orders');
    const wrong = await cli(['status'], { ...env, PULSEGATE_ADMIN_TOKEN: `${TOKEN}x` });
    expect(wrong).toMatchObject({ code: 1, err: 'the admin token was rejected' });
    expect(JSON.stringify([status, wrong])).not.toContain(TOKEN);
    expect((await cli(['status'], {})).code).toBe(1);
  });
});
