import { render, screen } from '@testing-library/react';
import {
  clientsResponseSchema,
  configResponseSchema,
  systemResponseSchema,
} from '@pulsegate/admin-contract';
import { describe, expect, it, vi } from 'vitest';
import { fakeApi, routesConfigOf, trafficWindow } from '../test/fixtures.ts';
import Configuration from './Configuration.tsx';
import Guides from './Guides.tsx';
import Keys from './Keys.tsx';
import System from './System.tsx';

const envelope = () => trafficWindow().window.envelope();
const props = (api: ReturnType<typeof fakeApi>) => ({ api, onUnauthorized: vi.fn() });

describe('read-only screens (ADR-0065)', () => {
  it('Keys lists client and key ids with status and expiry', async () => {
    const data = clientsResponseSchema.parse({
      ...envelope(),
      clients: [{ id: 'acme', enabled: false, keys: [{ id: 'k1', expiresAt: null }] }],
    });
    render(<Keys {...props(fakeApi({ clients: () => Promise.resolve(data) }))} />);
    expect(await screen.findByText('acme')).toBeDefined();
    expect(screen.getByText('Disabled')).toBeDefined();
    expect(screen.getByText('Never')).toBeDefined();
  });

  it('System shows version, listeners and readiness', async () => {
    const listener = { host: '127.0.0.1', port: 9090 };
    const data = systemResponseSchema.parse({
      ...envelope(),
      version: '9.9.9',
      nodeVersion: '24.0.0',
      ready: true,
      uptimeSeconds: 5,
      listeners: { public: listener, admin: listener, operations: listener },
      limits: { maxRequestBodyBytes: 1, maxResponseBodyBytes: 2 },
      shutdownTimeoutMs: 3,
      rateLimit: { mode: 'redis', healthy: false, degraded: true, target: 'redis:6379' },
      tracingEnabled: false,
      counts: { routes: 1, upstreams: 1, clients: 0 },
    });
    render(<System {...props(fakeApi({ system: () => Promise.resolve(data) }))} />);
    expect(await screen.findByText('9.9.9')).toBeDefined();
    expect(screen.getByText('Ready')).toBeDefined();
    expect(screen.getByText('Redis unavailable')).toBeDefined();
  });

  it('Configuration renders each section as text', async () => {
    const data = configResponseSchema.parse({
      ...envelope(),
      server: { acceptRequestId: false, trustedProxies: [] },
      rateLimit: { mode: 'local', redisFailurePolicy: null, maxBuckets: 1, commandTimeoutMs: 350 },
      responseCache: { maxEntries: 1, maxBytes: 1 },
      tracing: { enabled: false, sampleRatio: 1 },
      upstreams: [],
      routes: routesConfigOf(trafficWindow().window).routes,
    });
    render(<Configuration {...props(fakeApi({ config: () => Promise.resolve(data) }))} />);
    expect(await screen.findByText('Rate limiting')).toBeDefined();
    expect(screen.getByText(/"commandTimeoutMs": 350/)).toBeDefined();
  });

  it('Guides builds a request per route, with a key header only where needed', async () => {
    const data = routesConfigOf(trafficWindow().window);
    render(<Guides {...props(fakeApi({ routes: () => Promise.resolve(data) }))} />);
    expect(await screen.findByText('curl -i http://localhost:8080/api/orders')).toBeDefined();
    expect(
      screen.getByText("curl -i http://localhost:8080/api/payments -H 'X-API-Key: <your key>'"),
    ).toBeDefined();
  });
});
