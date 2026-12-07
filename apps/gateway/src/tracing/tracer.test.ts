import { describe, expect, it } from 'vitest';
import { InMemoryExporter, Tracer, otlpBody } from './index.ts';

function make(sampleRatio: number, random = () => 0, extra: { maxQueue?: number } = {}) {
  const exporter = new InMemoryExporter();
  let now = 1_000;
  const tracer = new Tracer({
    exporter,
    sampleRatio,
    random,
    now: () => (now += 5),
    flushIntervalMs: 60_000,
    ...extra,
  });
  return { exporter, tracer };
}

describe('Tracer (ADR-0054)', () => {
  it('records a child span in the parent trace with the parent’s span id', async () => {
    const { tracer, exporter } = make(1);
    const server = tracer.startSpan('gateway.request', 'server');
    const child = tracer.startSpan('gateway.upstream.attempt', 'client', server.context);
    child.end('ok');
    server.end('ok');
    await tracer.flush();
    const [first, second] = exporter.spans;
    expect(first?.parentSpanId).toBe(server.context.spanId);
    expect(first?.context.traceId).toBe(server.context.traceId);
    expect(second?.parentSpanId).toBeUndefined();
  });

  it('follows the parent’s sampling decision, and samples new traces by the ratio', async () => {
    const off = make(0, () => 0.5);
    off.tracer.startSpan('a', 'server').end();
    await off.tracer.flush();
    expect(off.exporter.spans).toHaveLength(0);

    const parent = { traceId: 'a'.repeat(32), spanId: 'b'.repeat(16), sampled: true };
    off.tracer.startSpan('b', 'server', parent).end(); // a sampled parent wins over ratio 0
    await off.tracer.flush();
    expect(off.exporter.spans).toHaveLength(1);

    const unsampled = off.tracer.startSpan('c', 'server', { ...parent, sampled: false });
    expect(unsampled.context.sampled).toBe(false);
    unsampled.end();
    await off.tracer.flush();
    expect(off.exporter.spans).toHaveLength(1);
  });

  it('records only allow-listed attributes with bounded values: no URLs, keys or header values', async () => {
    const { tracer, exporter } = make(1);
    const span = tracer.startSpan('s', 'server');
    span.setAttribute('url.full', 'http://x/?key=secret');
    span.setAttribute('http.request.header.authorization', 'Bearer abc');
    span.setAttribute('pulsegate.route', 'orders');
    span.setAttribute('pulsegate.outcome', 'x'.repeat(500));
    span.end();
    await tracer.flush();
    const attributes = exporter.spans[0]?.attributes ?? {};
    expect(Object.keys(attributes).sort()).toEqual(['pulsegate.outcome', 'pulsegate.route']);
    expect(String(attributes['pulsegate.outcome'])).toHaveLength(64);
  });

  it('ends a span once', async () => {
    const { tracer, exporter } = make(1);
    const span = tracer.startSpan('s', 'server');
    span.end('ok');
    span.end('error');
    await tracer.flush();
    expect(exporter.spans).toHaveLength(1);
    expect(exporter.spans[0]?.status).toBe('ok');
  });

  it('bounds its queue and counts what it drops; a failing exporter never throws', async () => {
    const { tracer } = make(1, () => 0, { maxQueue: 3 });
    for (let i = 0; i < 5; i++) tracer.startSpan('s', 'server').end();
    expect(tracer.dropped).toBe(2);
    const failing = new Tracer({
      exporter: { export: () => Promise.reject(new Error('down')) },
      sampleRatio: 1,
      flushIntervalMs: 60_000,
    });
    failing.startSpan('s', 'server').end();
    await expect(failing.shutdown()).resolves.toBeUndefined();
    expect(failing.dropped).toBe(1);
  });

  it('encodes OTLP JSON with ids, kinds and string/int attributes', () => {
    const body = otlpBody('pulsegate', [
      {
        name: 'gateway.request',
        kind: 'server',
        context: { traceId: 'a'.repeat(32), spanId: 'b'.repeat(16), sampled: true },
        parentSpanId: 'c'.repeat(16),
        startMs: 1000,
        endMs: 1005,
        status: 'ok',
        attributes: { 'pulsegate.route': 'orders', 'pulsegate.attempt': 2 },
      },
    ]) as { resourceSpans: { scopeSpans: { spans: Record<string, unknown>[] }[] }[] };
    const span = body.resourceSpans[0]?.scopeSpans[0]?.spans[0];
    expect(span).toMatchObject({
      traceId: 'a'.repeat(32),
      parentSpanId: 'c'.repeat(16),
      kind: 2,
      startTimeUnixNano: '1000000000',
      status: { code: 1 },
    });
    expect(span?.['attributes']).toEqual([
      { key: 'pulsegate.route', value: { stringValue: 'orders' } },
      { key: 'pulsegate.attempt', value: { intValue: '2' } },
    ]);
  });
});
