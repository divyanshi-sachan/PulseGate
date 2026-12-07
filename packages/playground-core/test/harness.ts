import { once } from 'node:events';
import { mkdtempSync, writeFileSync } from 'node:fs';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadClientsFile, parseConfigText } from '@pulsegate/config';
import { LocalTokenBucketLimiter } from '@pulsegate/rate-limiter';
import { createGateway, type Gateway } from '../../../apps/gateway/src/index.ts';
import { freePort } from '../../../apps/gateway/test/harness.ts';
import { createMockServer } from '../../../examples/mock-upstreams/src/index.ts';
import { generate } from '../../../scripts/gen-sandbox-config.ts';
import {
  HttpSandbox,
  manifestSchema,
  PlaygroundPool,
  type Clock,
  type GatewayReply,
  type SandboxPort,
  type Session,
  type SetManifest,
} from '../src/index.ts';

export const ADMIN_TOKEN = 'seeded-admin-token-DO-NOT-LEAK-0123456789';

/**
 * Fake time shared by the gateway and the core. `sleep` advances it immediately (plus a very short real wait so real I/O
 * can settle); `hold()` parks long waits so a test can observe a cooling set.
 */
export class FakeClock implements Clock {
  #time = 1_700_000_000_000;
  #parked: (() => void)[] | undefined;
  readonly now = () => this.#time;
  advance(ms: number): void {
    this.#time += ms;
  }
  async sleep(ms: number): Promise<void> {
    if (this.#parked !== undefined && ms > 60_000) {
      await new Promise<void>((resolve) => this.#parked?.push(resolve));
    }
    this.#time += ms;
    await new Promise((resolve) => setTimeout(resolve, Math.min(ms / 100, 20)));
  }
  hold(): () => void {
    const parked: (() => void)[] = [];
    this.#parked = parked;
    return () => {
      this.#parked = undefined;
      for (const resolve of parked) resolve();
    };
  }
}

export function must<T>(value: T | undefined): T {
  if (value === undefined) throw new Error('missing value');
  return value;
}

interface Mock {
  name: string;
  port: number;
  server: Server | undefined;
}

async function listen(mock: Mock): Promise<void> {
  const server = createMockServer({ name: mock.name });
  server.listen(mock.port, '127.0.0.1');
  await once(server, 'listening');
  mock.port = (server.address() as AddressInfo).port;
  mock.server = server;
}

async function stop(mock: Mock): Promise<void> {
  const { server } = mock;
  if (server === undefined) return;
  mock.server = undefined;
  server.closeAllConnections();
  server.close();
  await once(server, 'close');
}

/** Wraps the real sandbox so a test can record every request and falsify any read. */
export class Probe implements SandboxPort {
  readonly sent: { at: number; path: string }[] = [];
  reads = 0;
  onRead: SandboxPort['read'] | undefined;
  onMetrics: ((text: string) => string) | undefined;
  onSend: ((set: SetManifest, path: string) => Promise<GatewayReply> | undefined) | undefined;

  readonly inner: SandboxPort;
  readonly clock: FakeClock;

  constructor(inner: SandboxPort, clock: FakeClock) {
    this.inner = inner;
    this.clock = clock;
  }

  read(set: SetManifest) {
    this.reads++;
    return (this.onRead ?? this.inner.read.bind(this.inner))(set);
  }
  async metricsText() {
    const text = await this.inner.metricsText();
    return this.onMetrics?.(text) ?? text;
  }
  send(set: SetManifest, path: string) {
    this.sent.push({ at: this.clock.now(), path });
    return this.onSend?.(set, path) ?? this.inner.send(set, path);
  }
  replicaFor(url: string) {
    return this.inner.replicaFor(url);
  }
  replicaHealthy(replica: Parameters<SandboxPort['replicaHealthy']>[0]) {
    return this.inner.replicaHealthy(replica);
  }
  upstreamCalls(set: SetManifest) {
    return this.inner.upstreamCalls(set);
  }
}

export async function startSandbox(sets: number) {
  const clock = new FakeClock();
  const mocks: Mock[] = ['mock-1', 'mock-2', 'mock-3', 'mock-flaky'].map((name) => ({
    name,
    port: 0,
    server: undefined,
  }));
  for (const mock of mocks) await listen(mock);
  const urls = mocks.map((m) => `http://127.0.0.1:${String(m.port)}`);
  const generated = generate({
    sets,
    seed: 'gates',
    replicas: urls.slice(0, 3),
    flaky: urls[3] ?? '',
  });
  const clientsFile = join(mkdtempSync(join(tmpdir(), 'gates-')), 'clients.yaml');
  writeFileSync(clientsFile, generated.clientsYaml);
  const clients = await loadClientsFile(clientsFile);
  const [publicPort, adminPort, opsPort] = [await freePort(), await freePort(), await freePort()];
  const config = parseConfigText(generated.routesYaml, 'yaml');

  let gateway: Gateway | undefined;
  const startGateway = async () => {
    gateway = createGateway(config, {
      logger: false,
      clients,
      adminToken: ADMIN_TOKEN,
      processMetrics: false,
      breakerClock: clock.now,
      cacheClock: clock.now,
      statsClocks: { wallClock: clock.now, monotonic: clock.now },
      limiter: new LocalTokenBucketLimiter({ now: clock.now }),
    });
    await gateway.public.listen({ host: '127.0.0.1', port: publicPort });
    await gateway.admin?.listen({ host: '127.0.0.1', port: adminPort });
    await gateway.operations.listen({ host: '127.0.0.1', port: opsPort });
  };
  await startGateway();

  const local = (port: number) => `http://127.0.0.1:${String(port)}`;
  const probe = new Probe(
    new HttpSandbox({
      gatewayUrl: local(publicPort),
      adminUrl: local(adminPort),
      operationsUrl: local(opsPort),
      adminToken: ADMIN_TOKEN,
      keys: generated.keys,
      replicas: mocks.map((m, i) => ({ service: m.name, url: urls[i] ?? '' })),
    }),
    clock,
  );
  const events: unknown[] = [];
  let ids = 0;
  const manifest = manifestSchema.parse(generated.manifest);
  const pool = new PlaygroundPool({
    manifest,
    sandbox: probe,
    clock,
    randomId: () => `id-${String(++ids)}`,
    onEvent: (event) => events.push(event),
  });
  await pool.verifyAll();

  return {
    clock,
    probe,
    pool,
    manifest,
    events,
    keys: generated.keys,
    clientsYaml: generated.clientsYaml,
    addresses: [publicPort, adminPort, opsPort, ...mocks.map((m) => m.port)].map(String),
    async session(): Promise<Session> {
      const result = await pool.createSession();
      if (!result.ok) throw new Error(`no session: ${result.code}`);
      return result.session;
    },
    down: (index: number) => stop(must(mocks[index])),
    up: (index: number) => listen(must(mocks[index])),
    async restartGateway() {
      await gateway?.close();
      await startGateway();
    },
    async close() {
      await pool.settled();
      await gateway?.close();
      for (const mock of mocks) await stop(mock);
    },
  };
}

export type Sandbox = Awaited<ReturnType<typeof startSandbox>>;
