import { parseConfig } from '@pulsegate/config';
import { GATEWAY_ERRORS, type GatewayErrorCode } from '@pulsegate/shared';

const CAUSES: Record<GatewayErrorCode, string> = {
  BAD_REQUEST: 'The request is malformed, uses dot segments or asks for a protocol upgrade.',
  AUTHENTICATION_FAILED: 'The X-API-Key header is missing, unknown, expired or disabled.',
  ADMIN_AUTHENTICATION_FAILED: 'The admin bearer token is missing or wrong.',
  ROUTE_NOT_FOUND: 'No configured pathPrefix matches the request path.',
  METHOD_NOT_ALLOWED: 'A route matches the path but not the method.',
  PAYLOAD_TOO_LARGE: 'The request body exceeds server.limits.maxRequestBodyBytes.',
  RATE_LIMIT_EXCEEDED: 'The client used up its token bucket; see Retry-After.',
  INTERNAL_ERROR: 'A fault inside the gateway; the logs have the cause under the request id.',
  UPSTREAM_UNAVAILABLE: 'The upstream refused or dropped the connection.',
  UPSTREAM_RESPONSE_TOO_LARGE: 'The upstream body exceeds server.limits.maxResponseBodyBytes.',
  CIRCUIT_OPEN: 'The upstream failed repeatedly and its breaker is open for a while.',
  UPSTREAM_TIMEOUT: 'The upstream did not answer within the route deadline.',
  RATE_LIMITER_UNAVAILABLE: 'Redis is unavailable and the failure policy is closed.',
};

/** A description of a gateway error code, or undefined when the code is unknown. */
export function explainError(code: string) {
  if (!Object.hasOwn(GATEWAY_ERRORS, code)) return undefined;
  const known = code as GatewayErrorCode;
  return { code: known, ...GATEWAY_ERRORS[known], cause: CAUSES[known] };
}

export interface RouteSnippetInput {
  id: string;
  pathPrefix: string;
  upstreamUrl: string;
  capacity?: number;
  refillRatePerSecond?: number;
}

/** YAML for one route and its upstream, validated by the real config schema before it is returned. */
export function routeSnippet(input: RouteSnippetInput): string {
  const upstream = { id: `${input.id}-service`, baseUrl: input.upstreamUrl };
  const route = {
    id: input.id,
    pathPrefix: input.pathPrefix,
    methods: ['GET' as const],
    upstreamId: upstream.id,
    rateLimit: {
      capacity: input.capacity ?? 100,
      refillRatePerSecond: input.refillRatePerSecond ?? 50,
    },
  };
  parseConfig({ upstreams: [upstream], routes: [route] });
  const q = (value: string) => JSON.stringify(value);
  return [
    'upstreams:',
    `  - id: ${q(upstream.id)}`,
    `    baseUrl: ${q(upstream.baseUrl)}`,
    'routes:',
    `  - id: ${q(route.id)}`,
    `    pathPrefix: ${q(route.pathPrefix)}`,
    '    methods: [GET]',
    `    upstreamId: ${q(upstream.id)}`,
    '    auth: { required: true }',
    `    rateLimit: { capacity: ${String(route.rateLimit.capacity)}, refillRatePerSecond: ${String(route.rateLimit.refillRatePerSecond)} }`,
    '',
  ].join('\n');
}
