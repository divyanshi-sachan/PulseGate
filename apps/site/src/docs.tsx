/** The documentation pages. Facts come from the code: error codes are typed against the registry, YAML is validated. */
import type { ReactNode } from 'react';
import { GATEWAY_ERRORS, type GatewayErrorCode } from '../../../packages/shared/src/errors.ts';
import { REPO } from './content.ts';
import { PULL_COMMAND } from './setup/model.ts';
import { CLIENTS, FULL_ROUTE, MINIMAL, REDIS } from './snippets.ts';

export const Code = ({ children }: { children: string }) => (
  <pre tabIndex={0}>
    <code>{children}</code>
  </pre>
);

function Rows({ head, rows }: { head: [string, string]; rows: [string, string][] }) {
  return (
    <div className="scroll">
      <table>
        <thead>
          <tr>
            <th scope="col">{head[0]}</th>
            <th scope="col">{head[1]}</th>
          </tr>
        </thead>
        <tbody>
          {rows.map(([a, b]) => (
            <tr key={a}>
              <td>
                <code>{a}</code>
              </td>
              <td>{b}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

const CAUSES: Record<GatewayErrorCode, string> = {
  BAD_REQUEST: 'Malformed request, dot segments in the path, or a protocol upgrade.',
  AUTHENTICATION_FAILED: 'X-API-Key is missing, unknown, expired or disabled.',
  ADMIN_AUTHENTICATION_FAILED: 'The admin bearer token is missing or wrong.',
  ROUTE_NOT_FOUND: 'No route’s pathPrefix matches the path.',
  METHOD_NOT_ALLOWED: 'The path matches a route but the method does not.',
  PAYLOAD_TOO_LARGE: 'The body is over server.limits.maxRequestBodyBytes.',
  RATE_LIMIT_EXCEEDED: 'The client’s bucket is empty. Wait for Retry-After.',
  INTERNAL_ERROR: 'A fault in the gateway. Search the logs for the request id.',
  UPSTREAM_UNAVAILABLE: 'Your API refused or dropped the connection. Check its address.',
  UPSTREAM_RESPONSE_TOO_LARGE: 'The response is over server.limits.maxResponseBodyBytes.',
  CIRCUIT_OPEN: 'Your API failed repeatedly, so calls are paused for a while.',
  UPSTREAM_TIMEOUT: 'No answer within the route’s timeoutMs.',
  RATE_LIMITER_UNAVAILABLE: 'Redis is down and the failure policy is closed.',
};

export interface DocPage {
  path: string;
  nav: string;
  title: string;
  description: string;
  body: ReactNode;
}

export const docPages: DocPage[] = [
  {
    path: '/docs/',
    nav: 'Overview',
    title: 'PulseGate documentation',
    description: 'What PulseGate is, the words it uses, and where to start.',
    body: (
      <>
        <h1>Documentation</h1>
        <p className="lead">
          PulseGate is a gateway you run yourself. Your clients call PulseGate; PulseGate calls your
          API and applies keys, limits, caching and failure handling on the way.
        </p>
        <h2>Words to know</h2>
        <Rows
          head={['Word', 'Meaning']}
          rows={[
            ['upstream', 'An API of yours that PulseGate forwards to.'],
            ['route', 'A path and methods, with the rules applied to them.'],
            ['client', 'An app that calls the gateway, identified by an API key.'],
            [
              'listener',
              'A port the gateway serves: 8080 traffic, 9090 dashboard, 9091 health and metrics.',
            ],
            [
              'digest',
              'The SHA-256 hash of an API key; the clients file stores it instead of the key.',
            ],
            [
              'token bucket',
              'A limit that refills at a steady rate, so a client can burst up to the bucket size.',
            ],
            [
              'circuit breaker',
              'A switch that pauses calls to an upstream after repeated failures.',
            ],
            ['single-flight', 'Simultaneous cache misses for one key make a single upstream call.'],
          ]}
        />
        <h2>Where to start</h2>
        <ul>
          <li>
            <a href="/get-started/">Setup guide</a>: answer a few questions and get your files.
          </li>
          <li>
            <a href="/docs/quickstart/">Quickstart</a>: the same by hand, in five steps.
          </li>
          <li>
            <a href="/docs/deployment/">Deployment</a>: before real traffic.
          </li>
        </ul>
      </>
    ),
  },
  {
    path: '/docs/quickstart/',
    nav: 'Quickstart',
    title: 'PulseGate quickstart',
    description: 'Put PulseGate in front of your own API with Docker in five steps.',
    body: (
      <>
        <h1>Quickstart</h1>
        <p>
          You need Docker and an HTTP API to protect. This example assumes it runs on your computer
          on port 3000. The gateway is a published image, so there is nothing to clone or build.
        </p>
        <h2>1. Get the gateway</h2>
        <Code>{PULL_COMMAND}</Code>
        <p>
          Prefer to build it yourself? Clone the repository and run{' '}
          <code>docker build --target gateway -t pulsegate .</code>, then use <code>pulsegate</code>{' '}
          as the image name below.
        </p>
        <h2>2. Describe your API</h2>
        <p>
          In a new folder, save this as <code>routes.yaml</code>:
        </p>
        <Code>{MINIMAL}</Code>
        <h2>3. Create an API key</h2>
        <p>
          Routes require a key by default. The easiest way is the{' '}
          <a href="/get-started/">setup guide</a>: it creates a key in your browser and gives you a{' '}
          <code>clients.yaml</code> with its digest. Keep the key; the gateway only stores the
          digest.
        </p>
        <p>
          Alternative: in the folder you cloned (needs Node.js 24 and pnpm), run this. It prints the
          key once, and a block with its digest. Put that block in <code>clients.yaml</code> next to{' '}
          <code>routes.yaml</code>.
        </p>
        <Code>{`pnpm install
pnpm keygen --client my-app`}</Code>
        <h2>4. Start the gateway</h2>
        <Code>{`docker run --rm --name pulsegate -p 8080:8080 \\
  --add-host=host.docker.internal:host-gateway \\
  -v "$PWD/routes.yaml:/config/routes.yaml:ro" \\
  -e PULSEGATE_CONFIG=/config/routes.yaml \\
  -v "$PWD/clients.yaml:/config/clients.yaml:ro" \\
  -e PULSEGATE_CLIENTS=/config/clients.yaml \\
  pulsegate`}</Code>
        <h2>5. Call your API through it</h2>
        <Code>{`curl -i http://localhost:8080/api \\
  -H "x-api-key: <your key>"`}</Code>
        <p>
          You should see your API’s answer with <code>X-RateLimit-*</code> and{' '}
          <code>X-Request-ID</code> headers. Without the key you get 401. If you get 502 or 404, see{' '}
          <a href="/docs/errors/">errors</a>.
        </p>
      </>
    ),
  },
  {
    path: '/docs/configuration/',
    nav: 'Configuration',
    title: 'PulseGate configuration',
    description: 'The routes file, the clients file and the environment variables.',
    body: (
      <>
        <h1>Configuration</h1>
        <p>
          Two YAML files, read once at start. Unknown keys are rejected, so a typo stops the start
          with a message instead of being ignored. Check a file without starting:{' '}
          <code>pulsegate validate routes.yaml</code>.
        </p>
        <h2>A fuller route</h2>
        <Code>{FULL_ROUTE}</Code>
        <h2>Route settings</h2>
        <Rows
          head={['Setting', 'Meaning (default)']}
          rows={[
            ['pathPrefix', 'Matches whole path segments; the longest match wins.'],
            ['methods', 'HTTP methods this route accepts.'],
            ['upstreamId', 'Which upstream receives the request.'],
            ['stripPrefix', 'Forward without the prefix (false).'],
            ['auth.required', 'Require an API key (true).'],
            ['rateLimit', 'capacity and refillRatePerSecond. Required.'],
            [
              'rateLimit.lease',
              'Redis mode only: take size tokens per Redis call (off unless set).',
            ],
            ['timeoutMs', 'Total deadline including retries (3000).'],
            ['attemptTimeoutMs', 'Cut-off for one attempt, at most timeoutMs (not set).'],
            ['retries.maxAttempts', 'Total attempts, first included (1, no retry; at most 10).'],
            ['retries.baseDelayMs', 'Starting delay between attempts, before jitter (50).'],
            ['retries.maxDelayMs', 'Longest delay between attempts (1000).'],
            [
              'retries.retryableStatuses',
              'Statuses that trigger a retry: 408, 429 or 5xx ([502, 503, 504]).',
            ],
            ['cache.enabled', 'Cache successful GET responses (false); needs ttlSeconds.'],
            ['cache.ttlSeconds', 'How long an entry lives, 1 to 86400. Required when enabled.'],
            [
              'cache.scope',
              'client keeps entries per API client; shared uses one for all (client).',
            ],
            ['cache.maxResponseBytes', 'Largest response that is cached (262144).'],
            [
              'cache.varyHeaders',
              'Request headers that split entries; not credential headers ([]).',
            ],
            ['cache.coalesce', 'Single-flight for simultaneous misses (true).'],
            ['forwarding.authorization', 'Pass the Authorization header upstream (false).'],
            ['forwarding.forwardedHost', 'Pass the original Host header upstream (false).'],
          ]}
        />
        <h2>Clients file</h2>
        <Code>{CLIENTS}</Code>
        <p>
          The digest above is a placeholder: use the one <code>pnpm keygen</code> prints. Set{' '}
          <code>enabled: false</code> to revoke a client, then restart.
        </p>
        <h2>Environment variables</h2>
        <Rows
          head={['Variable', 'Meaning']}
          rows={[
            ['PULSEGATE_CONFIG', 'Path of the routes file.'],
            ['PULSEGATE_CLIENTS', 'Path of the clients file.'],
            ['ADMIN_TOKEN', 'At least 32 characters. Without it the dashboard is off.'],
            ['REDIS_URL', 'Required in Redis mode.'],
            ['LOG_LEVEL', 'info by default.'],
            ['OTEL_EXPORTER_OTLP_ENDPOINT', 'Turns tracing on (experimental).'],
          ]}
        />
        <p>
          <a href={`${REPO}/blob/main/config/routes.example.yaml`}>
            Every option, with comments and defaults
          </a>
        </p>
      </>
    ),
  },
  {
    path: '/docs/reliability/',
    nav: 'Limits and reliability',
    title: 'Rate limits, caching, retries and circuit breakers in PulseGate',
    description: 'How each protection behaves, so there are no surprises under load.',
    body: (
      <>
        <h1>Limits and reliability</h1>
        <h2>Rate limits</h2>
        <p>
          Each route gives each client a token bucket (per IP address when the route needs no key).{' '}
          <code>capacity</code> is the burst; <code>refillRatePerSecond</code> is the sustained
          rate. By default every gateway instance counts on its own. To share one budget, use Redis
          and choose what happens when Redis is down:
        </p>
        <Code>{REDIS}</Code>
        <h2>Caching</h2>
        <p>
          Only successful GET responses, for the time you set. Responses marked private or no-store
          are not cached, and on keyed routes each client has its own entries unless you choose
          shared. A request that carries a Cookie header is never cached, because the response may
          be personal. Saved changes appear in cached reads only after the cache time runs out.
          Simultaneous misses make one upstream call. The cache is per instance.
        </p>
        <h2>Retries</h2>
        <p>
          Off until you set <code>maxAttempts</code> above 1. Only GET, HEAD and OPTIONS without a
          body are retried, with growing random delays, and never past <code>timeoutMs</code>.
        </p>
        <h2>Circuit breakers</h2>
        <p>
          After repeated failures the upstream’s breaker opens and the gateway answers 503
          immediately. After <code>openDurationMs</code> it lets a probe through and closes again if
          it succeeds. 4xx responses never count as failures.
        </p>
      </>
    ),
  },
  {
    path: '/docs/deployment/',
    nav: 'Deployment',
    title: 'Deploying PulseGate',
    description: 'TLS, secrets, health checks, replicas, monitoring and upgrades.',
    body: (
      <>
        <h1>Deployment</h1>
        <p className="note">
          No release is tagged yet and capacity on Linux has not been measured. Test with your own
          traffic before depending on it.
        </p>
        <h2>TLS</h2>
        <p>
          PulseGate speaks plain HTTP. Put a TLS proxy or load balancer in front and do not expose
          port 8080 directly. An example Caddyfile (not part of the tested stack):
        </p>
        <Code>{`api.your-domain.com {
  reverse_proxy pulsegate:8080
}`}</Code>
        <p>
          List that proxy’s address in <code>server.trustedProxies</code> so client addresses are
          read from <code>X-Forwarded-For</code>.
        </p>
        <h2>Ports and secrets</h2>
        <ul>
          <li>Publish only 8080 (behind TLS). Keep 9090 and 9091 private.</li>
          <li>Pass ADMIN_TOKEN and REDIS_URL from your secret store, never in YAML.</li>
          <li>Keep clients.yaml readable only by the gateway; it holds digests, not keys.</li>
        </ul>
        <h2>Health and shutdown</h2>
        <p>
          <code>/health</code> and <code>/ready</code> are on port 9091, bound to 127.0.0.1 unless
          you change <code>operations.host</code>. On SIGTERM the gateway stops being ready and
          drains requests for <code>shutdownTimeoutMs</code>.
        </p>
        <h2>More than one instance</h2>
        <p>
          Run identical instances behind your load balancer. Use Redis for shared rate limits.
          Caches, circuit breakers and dashboard statistics stay per instance.
        </p>
        <h2>Changing configuration and upgrading</h2>
        <p>
          Validate the new file, then restart instances one at a time, waiting for each to be ready.
          There is no live reload. To roll back, start the previous image with the previous files.
        </p>
      </>
    ),
  },
  {
    path: '/docs/monitoring/',
    nav: 'Dashboard and CLI',
    title: 'PulseGate dashboard, metrics and command line',
    description: 'Turn on the dashboard, scrape Prometheus metrics and use the pulsegate command.',
    body: (
      <>
        <h1>Dashboard and CLI</h1>
        <h2>Dashboard</h2>
        <p>
          Set <code>ADMIN_TOKEN</code> and open <code>/admin/ui/</code> on port 9090. It is
          read-only: traffic, routes, upstreams, cache, limits, keys (never the keys themselves),
          configuration and system. In Docker, also set <code>admin.host</code> to 0.0.0.0 and
          publish the port on 127.0.0.1.
        </p>
        <h2>Metrics</h2>
        <p>
          Prometheus scrapes <code>/metrics</code> on port 9091: requests by route and status class,
          latency, upstream attempts, retries, rate-limit decisions, cache results and breaker
          state.
        </p>
        <h2>Command line</h2>
        <p>Run from a clone of the repository after pnpm install and pnpm build.</p>
        <Rows
          head={['Command', 'Does']}
          rows={[
            ['pulsegate init', 'Writes a starter routes.yaml and clients.yaml.'],
            ['pulsegate validate <file>', 'Checks a configuration offline.'],
            ['pulsegate keygen --client <id>', 'Creates an API key and its digest.'],
            ['pulsegate status', 'Gateway and upstream health.'],
            ['pulsegate routes', 'Lists configured routes.'],
            ['pulsegate explain <CODE>', 'Explains an error code.'],
          ]}
        />
      </>
    ),
  },
  {
    path: '/docs/errors/',
    nav: 'Errors',
    title: 'PulseGate error codes and troubleshooting',
    description: 'Every error code the gateway returns, with its likely cause.',
    body: (
      <>
        <h1>Errors</h1>
        <p>Every error the gateway itself produces has this shape:</p>
        <Code>{`{ "error": { "code": "ROUTE_NOT_FOUND", "message": "Route not found", "requestId": "req_..." } }`}</Code>
        <div className="scroll">
          <table>
            <thead>
              <tr>
                <th scope="col">Code</th>
                <th scope="col">Status</th>
                <th scope="col">Likely cause</th>
              </tr>
            </thead>
            <tbody>
              {(Object.keys(GATEWAY_ERRORS) as GatewayErrorCode[]).map((code) => (
                <tr key={code}>
                  <td>
                    <code>{code}</code>
                  </td>
                  <td>{GATEWAY_ERRORS[code].status}</td>
                  <td>{CAUSES[code]}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <h2>It does not start</h2>
        <p>
          The message names the file and field. Common causes: an unknown key, a route needing a key
          with no clients file, or Redis mode without a failure policy or REDIS_URL.
        </p>
        <h2>502 from Docker with an API on your computer</h2>
        <p>
          <code>localhost</code> inside the container is the container. Use{' '}
          <code>host.docker.internal</code>, and make sure your API listens on an address Docker can
          reach.
        </p>
      </>
    ),
  },
];
