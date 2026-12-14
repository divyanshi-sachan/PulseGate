import {
  cacheResponseSchema,
  rateLimitsResponseSchema,
  routesResponseSchema,
  statsResponseSchema,
  systemResponseSchema,
  upstreamsResponseSchema,
} from '@pulsegate/admin-contract';
import type { z } from 'zod';

/** Its message never contains the token. */
export class AdminClientError extends Error {
  override readonly name = 'AdminClientError';
}

export interface AdminClientOptions {
  url: string;
  token: string;
  timeoutMs?: number;
  /** Permit a bearer token over plain http to a non-loopback host. Defaults to PULSEGATE_ALLOW_INSECURE_ADMIN=1. */
  allowInsecure?: boolean;
}

const LOOPBACK_HOSTS = new Set(['127.0.0.1', '[::1]', 'localhost']);

/**
 * GET-only client for the admin API. Every response is validated against the strict contracts, so nothing outside the
 * allowlisted fields is ever passed on. Redirects are refused, so the token only reaches the configured address.
 */
export function createAdminClient({
  url,
  token,
  timeoutMs = 5000,
  allowInsecure = process.env['PULSEGATE_ALLOW_INSECURE_ADMIN'] === '1',
}: AdminClientOptions) {
  const base = new URL(url);
  if (base.protocol !== 'http:' && base.protocol !== 'https:') {
    throw new AdminClientError('the admin URL must be http or https');
  }
  if (base.protocol === 'http:' && !allowInsecure && !LOOPBACK_HOSTS.has(base.hostname)) {
    throw new AdminClientError(
      `refusing to send the admin token over plain http to ${base.host}; use https, or set PULSEGATE_ALLOW_INSECURE_ADMIN=1 to override (ADR-0070)`,
    );
  }
  async function get<S extends z.ZodType>(path: string, schema: S): Promise<z.output<S>> {
    let response: Response;
    try {
      response = await fetch(new URL(`/admin/api/${path}`, base), {
        headers: { authorization: `Bearer ${token}`, accept: 'application/json' },
        redirect: 'error',
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch {
      throw new AdminClientError(`the admin API at ${base.host} could not be reached`);
    }
    if (response.status === 401) throw new AdminClientError('the admin token was rejected');
    if (!response.ok) {
      throw new AdminClientError(`the admin API answered ${String(response.status)}`);
    }
    const parsed = schema.safeParse(await response.json().catch(() => undefined));
    if (!parsed.success) {
      throw new AdminClientError('the admin API response does not match the contract');
    }
    return parsed.data;
  }
  return {
    system: () => get('system', systemResponseSchema),
    routes: () => get('routes', routesResponseSchema),
    upstreams: () => get('upstreams?buckets=0', upstreamsResponseSchema),
    stats: (route: string, buckets = 0) =>
      get(
        `stats?routes=${encodeURIComponent(route)}&buckets=${String(buckets)}`,
        statsResponseSchema,
      ),
    rateLimits: () => get('rate-limits', rateLimitsResponseSchema),
    cache: () => get('cache', cacheResponseSchema),
  };
}

export type AdminClient = ReturnType<typeof createAdminClient>;
