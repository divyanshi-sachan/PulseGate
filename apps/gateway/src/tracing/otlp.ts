import type { FinishedSpan, SpanExporter } from './tracer.ts';

const KIND = { internal: 1, server: 2, client: 3 } as const;
const STATUS = { unset: 0, ok: 1, error: 2 } as const;

function nanos(ms: number): string {
  return `${String(Math.round(ms))}000000`;
}

function attribute(key: string, value: string | number | boolean) {
  if (typeof value === 'number') return { key, value: { intValue: String(Math.trunc(value)) } };
  if (typeof value === 'boolean') return { key, value: { boolValue: value } };
  return { key, value: { stringValue: value } };
}

/** OTLP/HTTP JSON body for a batch (https://opentelemetry.io/docs/specs/otlp/#json-protobuf-encoding). */
export function otlpBody(serviceName: string, spans: readonly FinishedSpan[]): unknown {
  return {
    resourceSpans: [
      {
        resource: { attributes: [attribute('service.name', serviceName)] },
        scopeSpans: [
          {
            scope: { name: 'pulsegate' },
            spans: spans.map((span) => ({
              traceId: span.context.traceId,
              spanId: span.context.spanId,
              ...(span.parentSpanId === undefined ? {} : { parentSpanId: span.parentSpanId }),
              name: span.name,
              kind: KIND[span.kind],
              startTimeUnixNano: nanos(span.startMs),
              endTimeUnixNano: nanos(span.endMs),
              attributes: Object.entries(span.attributes).map(([k, v]) => attribute(k, v)),
              status: { code: STATUS[span.status] },
            })),
          },
        ],
      },
    ],
  };
}

/** Posts batches to `<endpoint>/v1/traces`. Failures are thrown to the tracer, which counts and drops them. */
export class OtlpHttpExporter implements SpanExporter {
  readonly #url: string;
  readonly #serviceName: string;

  constructor(endpoint: string, serviceName: string) {
    this.#url = `${endpoint.replace(/\/+$/, '')}/v1/traces`;
    this.#serviceName = serviceName;
  }

  async export(spans: readonly FinishedSpan[]): Promise<void> {
    const response = await fetch(this.#url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(otlpBody(this.#serviceName, spans)),
      signal: AbortSignal.timeout(2000),
    });
    await response.body?.cancel();
    if (!response.ok) throw new Error(`OTLP export failed: ${String(response.status)}`);
  }
}
