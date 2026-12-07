import { z } from 'zod';
import type { SetManifest } from './manifest.ts';

/**
 * The closed scenario catalogue (LIVE_DEMO_ARCHITECTURE.md section 6): a visitor picks a scenario and bounded numbers,
 * never a URL, path, header, method or body. Anything else fails validation before the gateway is touched.
 */
export const scenarioSchema = z.discriminatedUnion('scenario', [
  z.strictObject({ scenario: z.literal('routing'), count: z.int().min(1).max(5) }),
  z.strictObject({ scenario: z.literal('cache') }),
  z.strictObject({ scenario: z.literal('rate-limit'), count: z.int().min(1).max(30) }),
  z.strictObject({ scenario: z.literal('retry'), variant: z.enum(['recover', 'exhaust']) }),
  z.strictObject({ scenario: z.literal('breaker'), count: z.int().min(1).max(8) }),
]);

export type Scenario = z.infer<typeof scenarioSchema>;

export interface PlannedRequest {
  /** Path and query on the sandbox gateway, built only from the set's own prefix. */
  path: string;
}

/** `nonce` is unique per run, so cache and fail-counter keys never repeat across sessions. */
export function buildRequests(
  set: SetManifest,
  scenario: Scenario,
  nonce: string,
): { requests: PlannedRequest[]; concurrency: number } {
  const path = (kind: string, query = '') => ({
    path: `${set.pathPrefix}/${kind}/item-${nonce}${query}`,
  });
  const repeat = (count: number, request: PlannedRequest) =>
    Array.from({ length: count }, () => request);
  switch (scenario.scenario) {
    case 'routing':
      return { requests: repeat(scenario.count, path('route')), concurrency: 1 };
    case 'cache':
      return { requests: repeat(2, path('cache')), concurrency: 1 };
    case 'rate-limit':
      return { requests: repeat(scenario.count, path('limit')), concurrency: 5 };
    case 'retry': {
      const failures = scenario.variant === 'recover' ? 2 : 3;
      const query = `?_failTimes=${String(failures)}&_key=${nonce}`;
      return { requests: [path('retry', query)], concurrency: 1 };
    }
    case 'breaker':
      return { requests: repeat(scenario.count, path('breaker', '?_status=503')), concurrency: 1 };
  }
}
