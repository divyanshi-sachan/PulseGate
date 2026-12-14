/**
 * Turns a few answers into the files and commands needed to run PulseGate in front of an API. Pure and browser-safe; a
 * test feeds its output to the real configuration schema, so the guide cannot drift from the gateway.
 */
export interface Answers {
  upstreamUrl: string;
  pathPrefix: string;
  stripPrefix: boolean;
  writes: boolean;
  auth: boolean;
  clientId: string;
  capacity: number;
  refillPerSecond: number;
  cacheSeconds: number;
  retry: boolean;
  dashboard: boolean;
  /** Pages on another website call this API from the browser (adds the CORS preflight route). */
  browser: boolean;
  /** Pass the caller's Authorization header to your API (your API has its own logins). */
  forwardAuth: boolean;
  /** A real path of your API for the test command; empty means the exposed path. */
  testPath: string;
}

export const DEFAULTS: Answers = {
  upstreamUrl: 'http://host.docker.internal:3000',
  pathPrefix: '/api',
  stripPrefix: false,
  writes: false,
  auth: true,
  clientId: 'my-app',
  capacity: 60,
  refillPerSecond: 1,
  cacheSeconds: 0,
  retry: true,
  dashboard: false,
  browser: false,
  forwardAuth: false,
  testPath: '',
};

export interface Secrets {
  /** Shown to the user once; only its digest goes into a file. */
  apiKey: string;
  apiKeySha256: string;
  adminToken: string;
}

export function problems(a: Answers): Partial<Record<keyof Answers, string>> {
  const out: Partial<Record<keyof Answers, string>> = {};
  let url: URL | undefined;
  try {
    url = new URL(a.upstreamUrl);
  } catch {
    url = undefined;
  }
  if (url === undefined || !['http:', 'https:'].includes(url.protocol)) {
    out.upstreamUrl = 'Enter an http:// or https:// address.';
  } else if (url.search !== '' || url.hash !== '' || url.username !== '' || url.password !== '') {
    out.upstreamUrl = 'Leave out queries, fragments and passwords.';
  }
  if (
    !/^\/(?:[A-Za-z0-9_~-][A-Za-z0-9._~-]*(?:\/[A-Za-z0-9_~-][A-Za-z0-9._~-]*)*)?$/.test(
      a.pathPrefix,
    )
  ) {
    out.pathPrefix = 'Start with / and use letters, digits, - . _ ~ with no trailing slash.';
  }
  if (a.auth && !/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(a.clientId)) {
    out.clientId = 'Use letters, digits, dot, dash or underscore.';
  }
  if (a.testPath !== '' && !/^\/[^\s]*$/.test(a.testPath)) {
    out.testPath = 'Start with / and leave out spaces.';
  }
  if (Number.isNaN(a.capacity)) out.capacity = 'Enter a number.';
  else if (!Number.isInteger(a.capacity) || a.capacity < 1) {
    out.capacity = 'A whole number, at least 1.';
  }
  if (Number.isNaN(a.refillPerSecond)) out.refillPerSecond = 'Enter a number.';
  else if (!(a.refillPerSecond > 0)) out.refillPerSecond = 'More than 0.';
  if (Number.isNaN(a.cacheSeconds)) out.cacheSeconds = 'Enter a number, or 0 to turn caching off.';
  else if (!Number.isInteger(a.cacheSeconds) || a.cacheSeconds < 0 || a.cacheSeconds > 86400) {
    out.cacheSeconds = 'A whole number from 0 (off) to 86400 (one day).';
  }
  return out;
}

const q = (value: string) => JSON.stringify(value);

export function routesYaml(a: Answers): string {
  const route = (id: string, methods: string, read: boolean, auth = a.auth) => [
    `  - id: ${id}`,
    `    pathPrefix: ${q(a.pathPrefix)}`,
    `    methods: [${methods}]`,
    '    upstreamId: my-api',
    ...(a.stripPrefix ? ['    stripPrefix: true'] : []),
    `    auth: { required: ${String(auth)} }`,
    `    rateLimit: { capacity: ${String(a.capacity)}, refillRatePerSecond: ${String(a.refillPerSecond)} }`,
    ...(a.forwardAuth && auth ? ['    forwarding: { authorization: true }'] : []),
    ...(read && a.retry ? ['    retries: { maxAttempts: 2 } # reads only'] : []),
    ...(read && a.cacheSeconds > 0
      ? [`    cache: { enabled: true, ttlSeconds: ${String(a.cacheSeconds)} }`]
      : []),
  ];
  return [
    ...(a.dashboard
      ? ['admin:', "  host: '0.0.0.0' # published on 127.0.0.1 only by the command below", '']
      : []),
    'upstreams:',
    '  - id: my-api',
    `    baseUrl: ${q(a.upstreamUrl)}`,
    '',
    'routes:',
    ...route('read', 'GET, HEAD', true),
    ...(a.browser ? route('preflight', 'OPTIONS', false, false) : []),
    ...(a.writes ? route('write', 'POST, PUT, PATCH, DELETE', false) : []),
    '',
  ].join('\n');
}

export function clientsYaml(a: Answers, sha256: string): string {
  return [
    'clients:',
    `  - id: ${q(a.clientId)}`,
    '    keys:',
    '      - id: k1',
    `        sha256: '${sha256}'`,
    '',
  ].join('\n');
}

export const IMAGE = 'ghcr.io/divyanshi-sachan/pulsegate:0.1.0';

export const PULL_COMMAND = `docker pull ${IMAGE}`;

/** For people who prefer to build from source instead of pulling the published image. */
export const BUILD_COMMAND = `git clone https://github.com/divyanshi-sachan/PulseGate.git
docker build --target gateway -t pulsegate ./PulseGate`;

export function runCommand(a: Answers, adminToken: string): string {
  return [
    'docker run --rm --name pulsegate -p 8080:8080',
    ...(a.dashboard ? ['-p 127.0.0.1:9090:9090', `-e ADMIN_TOKEN=${adminToken}`] : []),
    '--add-host=host.docker.internal:host-gateway',
    '-v "$PWD/routes.yaml:/config/routes.yaml:ro"',
    '-e PULSEGATE_CONFIG=/config/routes.yaml',
    ...(a.auth
      ? [
          '-v "$PWD/clients.yaml:/config/clients.yaml:ro"',
          '-e PULSEGATE_CLIENTS=/config/clients.yaml',
        ]
      : []),
    IMAGE,
  ].join(' \\\n  ');
}

export function testCommand(a: Answers, apiKey: string): string {
  const path = a.testPath === '' ? a.pathPrefix : a.testPath;
  const header = a.auth ? ` \\\n  -H "x-api-key: ${apiKey}"` : '';
  return `curl -i 'http://localhost:8080${path.replaceAll("'", '%27')}'${header}`;
}

const base64url = (bytes: Uint8Array) =>
  btoa(String.fromCharCode(...bytes))
    .replaceAll('+', '-')
    .replaceAll('/', '_')
    .replaceAll('=', '');

/** Same key format as the gateway (ADR-0031). Runs in the visitor's browser; nothing is sent anywhere. */
export async function newSecrets(): Promise<Secrets> {
  const random = () => base64url(crypto.getRandomValues(new Uint8Array(32)));
  const apiKey = `pg_${random()}`;
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(apiKey));
  const apiKeySha256 = [...new Uint8Array(digest)]
    .map((byte) => byte.toString(16).padStart(2, '0'))
    .join('');
  return { apiKey, apiKeySha256, adminToken: random() };
}
