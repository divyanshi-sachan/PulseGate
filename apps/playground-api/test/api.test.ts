import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PlaygroundPool } from '@pulsegate/playground-core';
import { afterEach, describe, expect, it } from 'vitest';
import {
  ADMIN_TOKEN,
  startSandbox,
  type Sandbox,
} from '../../../packages/playground-core/test/harness.ts';
import {
  createPlaygroundApi,
  IDLE_MS,
  loadStaticFiles,
  type PlaygroundApiOptions,
} from '../src/index.ts';
import { proxyTrustWarning } from '../src/trust-warning.ts';

/** The HTTP surface over the isolation core, including operations tests O1, O2 and O4. */
let sandbox: Sandbox | undefined;
afterEach(async () => {
  await sandbox?.close();
  sandbox = undefined;
});

async function start(sets = 2, extra: Partial<PlaygroundApiOptions> = {}) {
  const box = await startSandbox(sets);
  sandbox = box;
  const lines: string[] = [];
  const api = createPlaygroundApi({
    pool: box.pool,
    clock: box.clock,
    logger: { level: 'info', stream: { write: (line: string) => lines.push(line) } },
    ...extra,
  });
  const create = (cookie?: string, address = '198.51.100.7') =>
    api.app.inject({
      method: 'POST',
      url: '/api/session',
      remoteAddress: address,
      ...(cookie === undefined ? {} : { headers: { cookie } }),
    });
  const cookie = async (address?: string) => {
    const response = await create(undefined, address);
    expect(response.statusCode).toBe(201);
    return String(response.headers['set-cookie']).split(';')[0] ?? '';
  };
  const run = (session: string, payload: unknown) =>
    api.app.inject({
      method: 'POST',
      url: '/api/session/run',
      headers: { cookie: session, 'content-type': 'application/json' },
      payload: JSON.stringify(payload),
    });
  const view = (session: string) =>
    api.app.inject({ method: 'GET', url: '/api/session/view', headers: { cookie: session } });
  return { box, api, create, cookie, run, view, lines };
}

describe('playground API', () => {
  it('leases a set behind a strict cookie, runs a scenario and shows only that set', async () => {
    const t = await start();
    const created = await t.create();
    expect(created.statusCode).toBe(201);
    const set = String(created.headers['set-cookie']);
    for (const attribute of ['HttpOnly', 'SameSite=Strict', 'Secure', 'Path=/api']) {
      expect(set).toContain(attribute);
    }
    const session = set.split(';')[0] ?? '';
    const ran = await t.run(session, { scenario: 'cache' });
    expect(ran.json<{ results: { headers: Record<string, string> }[] }>().results).toMatchObject([
      { status: 200, headers: { 'x-cache': 'MISS' } },
      { status: 200, headers: { 'x-cache': 'HIT' } },
    ]);
    const seen = await t.view(session);
    expect(seen.statusCode).toBe(200);
    expect(seen.body).toContain('L1g1-cache');
    expect(seen.body).not.toContain('L2g1');
  });

  it('never exposes tokens, keys or addresses, and logs no client address', async () => {
    const t = await start();
    const session = await t.cookie();
    const bodies = [
      (await t.run(session, { scenario: 'breaker', count: 8 })).body,
      (await t.view(session)).body,
      (await t.run(session, { scenario: ADMIN_TOKEN })).body,
    ];
    const all = [...bodies, ...t.lines].join('\n');
    for (const secret of [ADMIN_TOKEN, ...Object.values(t.box.keys), '127.0.0.1', '198.51.100']) {
      expect(all).not.toContain(secret);
    }
  });

  it('rejects unknown input and oversize bodies without touching the gateway', async () => {
    const t = await start();
    const session = await t.cookie();
    expect((await t.run(session, { scenario: 'cache', url: 'http://x' })).statusCode).toBe(400);
    expect((await t.run(session, { scenario: 'x'.repeat(4000) })).statusCode).toBe(413);
    expect(t.box.probe.sent).toEqual([]);
    expect((await t.run('pg_demo=nope', { scenario: 'cache' })).statusCode).toBe(401);
  });

  it('caps requests per session per minute and sessions per address per hour', async () => {
    const t = await start();
    const session = await t.cookie();
    expect((await t.run(session, { scenario: 'rate-limit', count: 30 })).statusCode).toBe(200);
    expect((await t.run(session, { scenario: 'rate-limit', count: 30 })).statusCode).toBe(200);
    const over = await t.run(session, { scenario: 'cache' });
    expect(over.statusCode).toBe(429);
    expect(over.headers['retry-after']).toBe('60');
    t.box.clock.advance(60_000);
    expect((await t.run(session, { scenario: 'cache' })).statusCode).toBe(200);
    for (let i = 0; i < 4; i++) await t.create(session);
    expect((await t.create(session)).json()).toMatchObject({ code: 'QUOTA_EXCEEDED' });
    expect((await t.create(undefined, '203.0.113.9')).statusCode).not.toBe(429);
  });

  it('expires an idle session and releases its set', async () => {
    const t = await start(1);
    const session = await t.cookie();
    t.box.clock.advance(IDLE_MS);
    expect((await t.view(session)).statusCode).toBe(401);
    await t.box.pool.settled();
    expect(t.box.pool.states()).toEqual({ L1g1: 'ready' });
  });

  it('O1: draining ends every session and refuses new ones', async () => {
    const t = await start();
    const session = await t.cookie();
    t.api.drain();
    expect(t.api.sessionCount()).toBe(0);
    expect((await t.view(session)).statusCode).toBe(401);
    const refused = await t.create();
    expect(refused.statusCode).toBe(503);
    expect(refused.json()).toMatchObject({ code: 'DEMO_RESTARTING' });
  });

  it('O2: a restarted backend leases nothing until every set has been read', async () => {
    const t = await start();
    let n = 0;
    const fresh = new PlaygroundPool({
      manifest: t.box.manifest,
      sandbox: t.box.probe,
      clock: t.box.clock,
      randomId: () => `fresh-${String(++n)}`,
    });
    expect(await fresh.createSession()).toMatchObject({ ok: false, code: 'DEMO_UNAVAILABLE' });
  });

  it('O4: reports pool state without counts and honours the kill switch', async () => {
    let off = false;
    const t = await start(2, { disabled: () => off });
    const pool = await t.api.app.inject({ method: 'GET', url: '/api/pool' });
    expect(pool.json()).toEqual({ state: 'ok' });
    off = true;
    const refused = await t.create();
    expect(refused.statusCode).toBe(503);
    expect(refused.headers['retry-after']).toBe('300');
  });

  it('serves only the files it loaded', async () => {
    const root = mkdtempSync(join(tmpdir(), 'static-'));
    mkdirSync(join(root, 'playground'));
    writeFileSync(join(root, 'playground', 'index.html'), '<p>hi</p>');
    const t = await start(1, { static: loadStaticFiles(root) });
    const page = await t.api.app.inject({ method: 'GET', url: '/playground/' });
    expect(page.body).toBe('<p>hi</p>');
    expect(page.headers['content-security-policy']).toContain("default-src 'self'");
    for (const url of ['/playground/../../etc/passwd', '/%2e%2e/etc/passwd', '/nope']) {
      expect((await t.api.app.inject({ method: 'GET', url })).statusCode).toBe(404);
    }
  });
});

describe('proxy trust warning (ADR-0070)', () => {
  it('warns only for a non-loopback bind without TRUST_PROXY', () => {
    expect(proxyTrustWarning('0.0.0.0', undefined)).toMatch(/TRUST_PROXY is unset/);
    expect(proxyTrustWarning('10.0.0.5', '')).toMatch(/TRUST_PROXY/);
    expect(proxyTrustWarning('127.0.0.1', undefined)).toBeUndefined();
    expect(proxyTrustWarning('::1', undefined)).toBeUndefined();
    expect(proxyTrustWarning('0.0.0.0', '10.0.0.1')).toBeUndefined();
  });
});
