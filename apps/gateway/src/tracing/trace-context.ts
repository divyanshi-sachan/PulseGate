import { randomBytes } from 'node:crypto';

/** W3C Trace Context (https://www.w3.org/TR/trace-context/), version 00 only (ADR-0054). */
export interface SpanContext {
  /** 32 lowercase hex characters, not all zero. */
  traceId: string;
  /** 16 lowercase hex characters, not all zero. */
  spanId: string;
  sampled: boolean;
}

const TRACEPARENT = /^00-([0-9a-f]{32})-([0-9a-f]{16})-([0-9a-f]{2})$/;
const ALL_ZERO = /^0+$/;
export const MAX_TRACESTATE_BYTES = 512;

/**
 * Parses an inbound `traceparent`. Anything not exactly version 00 with non-zero ids is ignored (a new trace starts),
 * never repaired: a malformed header must not be able to inject odd values into traces or logs.
 */
export function parseTraceparent(value: string | string[] | undefined): SpanContext | undefined {
  if (typeof value !== 'string') return undefined; // absent, or repeated (ambiguous)
  const match = TRACEPARENT.exec(value);
  if (match === null) return undefined;
  const [, traceId, spanId, flags] = match as unknown as [string, string, string, string];
  if (ALL_ZERO.test(traceId) || ALL_ZERO.test(spanId)) return undefined;
  return { traceId, spanId, sampled: (Number.parseInt(flags, 16) & 1) === 1 };
}

export function formatTraceparent(context: SpanContext): string {
  return `00-${context.traceId}-${context.spanId}-${context.sampled ? '01' : '00'}`;
}

/** Passed through untouched, but only when it is printable ASCII and small; otherwise dropped. */
export function sanitizeTracestate(value: string | string[] | undefined): string | undefined {
  const joined = Array.isArray(value) ? value.join(',') : value;
  if (joined === undefined || joined === '') return undefined;
  if (Buffer.byteLength(joined) > MAX_TRACESTATE_BYTES) return undefined;
  return /^[\x20-\x7e]+$/.test(joined) ? joined : undefined;
}

export function newTraceId(random: (n: number) => Buffer = randomBytes): string {
  return nonZeroHex(random, 16);
}

export function newSpanId(random: (n: number) => Buffer = randomBytes): string {
  return nonZeroHex(random, 8);
}

function nonZeroHex(random: (n: number) => Buffer, bytes: number): string {
  for (;;) {
    const hex = random(bytes).toString('hex');
    if (!ALL_ZERO.test(hex)) return hex;
  }
}
