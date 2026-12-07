import { describe, expect, it } from 'vitest';
import { explain, problem, totals, type Reply } from './model.ts';

const reply = (extra: Partial<Reply>): Reply => ({
  status: 200,
  headers: {},
  service: null,
  errorCode: null,
  durationMs: 3,
  ...extra,
});
const answers = (r: Reply) => Object.fromEntries(explain(r, 'L1g1-cache'));

describe('playground explanation', () => {
  it('says what was not reported instead of inferring it', () => {
    const a = answers(reply({}));
    expect(a['Was the cache checked?']).toBe('not reported by the gateway');
    expect(a['Did the gateway call the upstream?']).toBe('not reported by the gateway');
  });

  it('explains a cache hit, a rejection and an open breaker', () => {
    expect(
      answers(reply({ headers: { 'x-cache': 'HIT' }, service: 'mock-1' }))[
        'Did the gateway call the upstream?'
      ],
    ).toBe('not called: served from the cache');
    expect(
      answers(reply({ status: 429, headers: { 'retry-after': '2' } }))['Was it rate limited?'],
    ).toBe('rejected, retry after 2 s');
    expect(
      answers(reply({ status: 503, errorCode: 'CIRCUIT_OPEN' }))[
        'Did the gateway call the upstream?'
      ],
    ).toBe('not called: the circuit breaker is open');
  });

  it('adds up only the matching counters and words refusals', () => {
    expect(
      totals([
        { name: 'pulsegate_requests_total', labels: {}, value: 2 },
        { name: 'pulsegate_cache_requests_total', labels: { result: 'miss' }, value: 1 },
      ]),
    ).toContainEqual(['Cache hits', 0]);
    expect(problem('DEMO_AT_CAPACITY', 30)).toBe('Every sandbox is in use. Try again in 30 s.');
  });
});
