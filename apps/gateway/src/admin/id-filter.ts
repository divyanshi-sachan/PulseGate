import { GatewayError } from '@pulsegate/shared';

/** Most ids one filtered admin request may name (ADR-0058). */
export const MAX_FILTER_IDS = 16;

/**
 * Reads an optional, comma-separated id filter from a raw request URL (`?routes=a,b`, `?ids=a,b`).
 * Returns undefined when the parameter is absent (the endpoint then answers exactly as before). Every malformed shape is a
 * 400, never a silent fallback to the unfiltered answer: a repeated parameter, an empty value, an empty segment, more than
 * `MAX_FILTER_IDS` ids, a duplicate id, or an id that is not configured. Error messages never echo the submitted ids.
 * The result is in configuration order, so the response order does not depend on the request.
 */
export function parseIdFilter(
  rawUrl: string,
  param: string,
  configured: readonly string[],
  kind: string,
): Set<string> | undefined {
  const queryStart = rawUrl.indexOf('?');
  if (queryStart === -1) return undefined;
  const values = new URLSearchParams(rawUrl.slice(queryStart + 1)).getAll(param);
  if (values.length === 0) return undefined;
  const bad = (message: string): GatewayError =>
    new GatewayError('BAD_REQUEST', { publicMessage: message });
  const [value] = values;
  if (values.length > 1 || value === undefined) {
    throw bad(`"${param}" must be given once`);
  }
  if (value === '') throw bad(`"${param}" must not be empty`);
  const ids = value.split(',');
  if (ids.some((id) => id === '')) throw bad(`"${param}" contains an empty id`);
  if (ids.length > MAX_FILTER_IDS) {
    throw bad(`"${param}" accepts at most ${String(MAX_FILTER_IDS)} ids`);
  }
  const requested = new Set(ids);
  if (requested.size !== ids.length) throw bad(`"${param}" contains a duplicate id`);
  const known = new Set(configured);
  if (ids.some((id) => !known.has(id))) throw bad(`"${param}" contains an unknown ${kind} id`);
  return requested;
}

/**
 * Optional `?buckets=n` (0..30): how many of the newest 10 s buckets each series carries (ADR-0058). Window totals are
 * unaffected. Absent means all of them; anything else is a 400.
 */
export function parseBucketLimit(rawUrl: string): number | undefined {
  const queryStart = rawUrl.indexOf('?');
  if (queryStart === -1) return undefined;
  const values = new URLSearchParams(rawUrl.slice(queryStart + 1)).getAll('buckets');
  if (values.length === 0) return undefined;
  const [value = ''] = values;
  if (values.length > 1 || !/^(?:[0-9]|[12][0-9]|30)$/.test(value)) {
    throw new GatewayError('BAD_REQUEST', {
      publicMessage: '"buckets" must be one integer from 0 to 30',
    });
  }
  return Number(value);
}
