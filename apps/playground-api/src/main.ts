import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import {
  HttpSandbox,
  manifestSchema,
  PlaygroundPool,
  systemClock,
} from '@pulsegate/playground-core';
import { createPlaygroundApi } from './app.ts';
import { proxyTrustWarning } from './trust-warning.ts';
import { loadStaticFiles } from './static-files.ts';

function required(name: string): string {
  const value = process.env[name];
  if (value === undefined || value === '') throw new Error(`${name} is required`);
  return value;
}

const json = (path: string): unknown => JSON.parse(readFileSync(path, 'utf8'));

const sandbox = new HttpSandbox({
  gatewayUrl: required('SANDBOX_GATEWAY_URL'),
  adminUrl: required('SANDBOX_ADMIN_URL'),
  operationsUrl: required('SANDBOX_OPERATIONS_URL'),
  adminToken: required('ADMIN_TOKEN'),
  keys: json(required('SANDBOX_KEYS_FILE')) as Record<string, string>,
  // "name=url,name=url", in the gateway's own target URLs.
  replicas: required('SANDBOX_REPLICAS')
    .split(',')
    .map((pair) => {
      const [service = '', url = ''] = pair.split('=');
      return { service, url };
    }),
});

const pool = new PlaygroundPool({
  manifest: manifestSchema.parse(json(required('SANDBOX_MANIFEST_FILE'))),
  sandbox,
  clock: systemClock,
  randomId: () => randomUUID(),
  onEvent: (event) => {
    api.app.log.info(event, 'playground set');
  },
});

const staticDir = process.env['PLAYGROUND_STATIC_DIR'];
const trustProxy = process.env['TRUST_PROXY'];
const api = createPlaygroundApi({
  pool,
  clock: systemClock,
  logger: { level: process.env['LOG_LEVEL'] ?? 'info' },
  secureCookie: process.env['COOKIE_SECURE'] !== 'false',
  disabled: () => process.env['PLAYGROUND_DISABLED'] === 'true',
  ...(trustProxy === undefined ? {} : { trustProxy: trustProxy.split(',') }),
  ...(staticDir === undefined ? {} : { static: loadStaticFiles(staticDir) }),
});

const host = process.env['HOST'] ?? '127.0.0.1';
const warning = proxyTrustWarning(host, trustProxy);
if (warning !== undefined) api.app.log.warn(warning);

await api.app.listen({ host, port: Number(process.env['PORT'] ?? '4100') });

/** No lease is granted before every set has been read; a restarted gateway is picked up the same way. */
let verifying = false;
async function recover(): Promise<void> {
  const { state, reason } = pool.publicState();
  if (verifying || state !== 'unavailable' || reason !== 'restart') return;
  verifying = true;
  try {
    await pool.verifyAll();
  } finally {
    verifying = false;
  }
}
void recover();
const timer = setInterval(() => {
  api.sweep();
  void recover();
}, 10_000);

for (const signal of ['SIGTERM', 'SIGINT'] as const) {
  process.once(signal, () => {
    clearInterval(timer);
    api.drain();
    void api.app.close().then(() => process.exit(0));
  });
}
