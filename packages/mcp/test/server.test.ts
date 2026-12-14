import type { AddressInfo } from 'node:net';
import { parseClients, parseConfig } from '@pulsegate/config';
import { createAdminClient } from '@pulsegate/cli';
import { afterEach, describe, expect, it } from 'vitest';
import { generateApiKey, hashApiKey } from '../../../apps/gateway/src/auth/api-key.ts';
import { createGateway } from '../../../apps/gateway/src/index.ts';
import { createServer, TOOLS } from '../src/index.ts';

const TOKEN = 'seeded-mcp-admin-token-must-never-appear';
const DIGEST = hashApiKey(generateApiKey());
const cleanups: (() => Promise<unknown>)[] = [];
afterEach(async () => {
  while (cleanups.length > 0) await cleanups.pop()?.();
});

const request = (method: string, params?: object, id = 1) =>
  JSON.stringify({ jsonrpc: '2.0', id, method, params });

interface ToolReply {
  result: { content: { text: string }[]; isError?: boolean };
}
async function call(handle: ReturnType<typeof createServer>, name: string, args: object = {}) {
  const line = await handle(request('tools/call', { name, arguments: args }));
  const { result } = JSON.parse(line ?? '') as ToolReply;
  return { text: result.content[0]?.text ?? '', isError: result.isError === true };
}

async function connected() {
  const gateway = createGateway(
    parseConfig({
      upstreams: [{ id: 'orders', baseUrl: 'http://127.0.0.1:1' }],
      routes: [
        {
          id: 'orders-route',
          pathPrefix: '/api/orders',
          methods: ['GET'],
          upstreamId: 'orders',
          rateLimit: { capacity: 7, refillRatePerSecond: 1 },
          cache: { enabled: true, ttlSeconds: 5 },
        },
      ],
    }),
    {
      logger: false,
      adminToken: TOKEN,
      clients: parseClients({ clients: [{ id: 'acme', keys: [{ id: 'k1', sha256: DIGEST }] }] }),
    },
  );
  cleanups.push(() => gateway.close());
  await gateway.admin?.listen({ host: '127.0.0.1', port: 0 });
  const port = (gateway.admin?.server.address() as AddressInfo).port;
  return createServer({
    admin: createAdminClient({ url: `http://127.0.0.1:${String(port)}`, token: TOKEN }),
  });
}

describe('read-only MCP server', () => {
  it('offers exactly the nine read-only tools', async () => {
    expect(Object.keys(TOOLS).sort()).toEqual([
      'explain_error_code',
      'generate_route_config',
      'get_cache_stats',
      'get_gateway_health',
      'get_rate_limit_config',
      'get_route_stats',
      'list_routes',
      'list_upstreams',
      'validate_config',
    ]);
    const handle = createServer({ admin: undefined });
    const listed = (await handle(request('tools/list'))) ?? '';
    expect(listed.match(/"readOnlyHint":true/g)).toHaveLength(9);
  });

  it('answers every gateway tool without leaking the token or a digest', async () => {
    const handle = await connected();
    const outputs = [];
    for (const [name, args] of [
      ['list_routes', {}],
      ['list_upstreams', {}],
      ['get_gateway_health', {}],
      ['get_route_stats', { route: 'orders-route' }],
      ['get_cache_stats', {}],
      ['get_rate_limit_config', { route: 'orders-route' }],
    ] as const) {
      const result = await call(handle, name, args);
      expect(result.isError, `${name}: ${result.text}`).toBe(false);
      outputs.push(result.text);
    }
    const text = outputs.join('');
    expect(text).toContain('"capacity":7');
    expect(text).not.toContain(TOKEN);
    expect(text).not.toContain(DIGEST);
  });

  it('offline tools validate and generate, and bad input is refused', async () => {
    const handle = createServer({ admin: undefined });
    const generated = await call(handle, 'generate_route_config', {
      id: 'users',
      pathPrefix: '/api/users',
      upstreamUrl: 'http://users:4000',
    });
    const checked = await call(handle, 'validate_config', { text: generated.text });
    expect(JSON.parse(checked.text)).toEqual({ valid: true, routes: 1, upstreams: 1 });
    const bad = await call(handle, 'validate_config', { text: 'routes: []' });
    expect(bad.text).toContain('"valid":false');
    expect((await call(handle, 'list_routes')).isError).toBe(true);
    expect((await call(handle, 'validate_config', { path: '/etc/passwd' })).isError).toBe(true);
    expect((await call(handle, 'constructor')).isError).toBe(true);
    expect(await handle('{')).toContain('-32700');
    expect(await handle(request('resources/list'))).toContain('-32601');
    expect(
      await handle(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' })),
    ).toBeUndefined();
  });
});

describe('JSON-RPC error codes', () => {
  const handle = createServer({ admin: undefined });
  const run = async (line: string) =>
    JSON.parse((await handle(line)) ?? '') as { id: unknown; error: { code: number } };

  it('invalid params give -32602 with the request id', async () => {
    const reply = await run('{"jsonrpc":"2.0","id":17,"method":"tools/call","params":[]}');
    expect(reply.id).toBe(17);
    expect(reply.error.code).toBe(-32602);
    expect((await run('{"jsonrpc":"2.0","id":"s","method":"x","params":5}')).id).toBe('s');
  });

  it('structurally invalid requests give -32600, keeping a usable id', async () => {
    const noMethod = await run('{"jsonrpc":"2.0","id":4}');
    expect(noMethod).toMatchObject({ id: 4, error: { code: -32600 } });
    const noId = await run('{"jsonrpc":"1.0","method":"ping"}');
    expect(noId).toMatchObject({ id: null, error: { code: -32600 } });
    expect(await run('{"jsonrpc":"2.0","id":{"a":1},"method":1}')).toMatchObject({
      id: null,
      error: { code: -32600 },
    });
  });

  it('batches and non-objects give -32600 with a null id', async () => {
    expect(await run('[{"jsonrpc":"2.0","id":1,"method":"ping"}]')).toMatchObject({
      id: null,
      error: { code: -32600 },
    });
    expect(await run('42')).toMatchObject({ id: null, error: { code: -32600 } });
  });

  it('only unparseable JSON gives -32700', async () => {
    expect(await run('{nope')).toMatchObject({ id: null, error: { code: -32700 } });
  });
});
