/** Configuration shown in the documentation. A test validates each one against the real schema. */
export const MINIMAL = `upstreams:
  - id: my-api
    baseUrl: 'http://host.docker.internal:3000'

routes:
  - id: read
    pathPrefix: '/api'
    methods: [GET]
    upstreamId: my-api
    rateLimit: { capacity: 60, refillRatePerSecond: 1 }
`;

export const FULL_ROUTE = `upstreams:
  - id: orders
    targets: ['http://orders-1:3000', 'http://orders-2:3000']
    loadBalancing: round-robin
    healthCheck: { path: '/healthz', intervalMs: 5000, timeoutMs: 1000 }
    circuitBreaker: { failureThreshold: 5, openDurationMs: 10000 }

routes:
  - id: get-orders
    pathPrefix: '/api/orders'
    methods: [GET]
    upstreamId: orders
    stripPrefix: false
    auth: { required: true }
    rateLimit: { capacity: 60, refillRatePerSecond: 1 }
    timeoutMs: 3000
    attemptTimeoutMs: 1000
    retries: { maxAttempts: 2, baseDelayMs: 50, maxDelayMs: 1000 }
    cache: { enabled: true, ttlSeconds: 30, scope: client }
`;

export const REDIS = `rateLimit:
  mode: redis
  redisFailurePolicy: closed # or open: fall back to per-instance limits

upstreams:
  - id: my-api
    baseUrl: 'http://my-api:3000'

routes:
  - id: read
    pathPrefix: '/api'
    methods: [GET]
    upstreamId: my-api
    rateLimit: { capacity: 60, refillRatePerSecond: 1 }
`;

export const CLIENTS = `clients:
  - id: billing-app
    name: 'Billing service'
    enabled: true
    keys:
      - id: '2026-a'
        sha256: '0000000000000000000000000000000000000000000000000000000000000000' # placeholder: use the digest from the setup guide or pnpm keygen
        expiresAt: '2027-01-01T00:00:00Z'
`;
