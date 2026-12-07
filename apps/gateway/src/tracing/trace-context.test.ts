import { describe, expect, it } from 'vitest';
import {
  formatTraceparent,
  newSpanId,
  newTraceId,
  parseTraceparent,
  sanitizeTracestate,
} from './trace-context.ts';

const TRACE = '4bf92f3577b34da6a3ce929d0e0e4736';
const SPAN = '00f067aa0ba902b7';

describe('traceparent (W3C, ADR-0054)', () => {
  it('parses a valid header, with the sampled flag', () => {
    expect(parseTraceparent(`00-${TRACE}-${SPAN}-01`)).toEqual({
      traceId: TRACE,
      spanId: SPAN,
      sampled: true,
    });
    expect(parseTraceparent(`00-${TRACE}-${SPAN}-00`)?.sampled).toBe(false);
    expect(parseTraceparent(`00-${TRACE}-${SPAN}-03`)?.sampled).toBe(true); // other flag bits are ignored
  });

  it.each([
    ['absent', undefined],
    ['repeated header', [`00-${TRACE}-${SPAN}-01`, `00-${TRACE}-${SPAN}-01`]],
    ['empty', ''],
    ['unknown version', `01-${TRACE}-${SPAN}-01`],
    ['version ff', `ff-${TRACE}-${SPAN}-01`],
    ['all-zero trace id', `00-${'0'.repeat(32)}-${SPAN}-01`],
    ['all-zero span id', `00-${TRACE}-${'0'.repeat(16)}-01`],
    ['uppercase hex', `00-${TRACE.toUpperCase()}-${SPAN}-01`],
    ['short trace id', `00-${TRACE.slice(1)}-${SPAN}-01`],
    ['long span id', `00-${TRACE}-${SPAN}0-01`],
    ['trailing data', `00-${TRACE}-${SPAN}-01-extra`],
    ['whitespace', ` 00-${TRACE}-${SPAN}-01`],
    ['non-hex', `00-${'g'.repeat(32)}-${SPAN}-01`],
    ['newline injection', `00-${TRACE}-${SPAN}-01\nx: y`],
  ])('ignores %s', (_name, value) => {
    expect(parseTraceparent(value)).toBeUndefined();
  });

  it('formats what it parses', () => {
    const header = `00-${TRACE}-${SPAN}-01`;
    const context = parseTraceparent(header);
    expect(context && formatTraceparent(context)).toBe(header);
    expect(formatTraceparent({ traceId: TRACE, spanId: SPAN, sampled: false })).toBe(
      `00-${TRACE}-${SPAN}-00`,
    );
  });

  it('generates non-zero ids of the right length', () => {
    expect(newTraceId()).toMatch(/^[0-9a-f]{32}$/);
    expect(newSpanId()).toMatch(/^[0-9a-f]{16}$/);
    const zeros = [Buffer.alloc(8), Buffer.from('0102030405060708', 'hex')];
    expect(newSpanId(() => zeros.shift() ?? Buffer.alloc(8))).toBe('0102030405060708');
  });
});

describe('tracestate', () => {
  it('passes small printable values through untouched', () => {
    expect(sanitizeTracestate('vendor=abc,other=1')).toBe('vendor=abc,other=1');
    expect(sanitizeTracestate(['a=1', 'b=2'])).toBe('a=1,b=2');
  });
  it('drops empty, oversized and non-printable values', () => {
    expect(sanitizeTracestate(undefined)).toBeUndefined();
    expect(sanitizeTracestate('')).toBeUndefined();
    expect(sanitizeTracestate(`a=${'x'.repeat(511)}`)).toBeUndefined(); // 513 bytes
    expect(sanitizeTracestate(`a=${'x'.repeat(510)}`)).toHaveLength(512);
    expect(sanitizeTracestate('a=1\r\nx: y')).toBeUndefined();
  });
});
