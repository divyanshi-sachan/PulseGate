import { newSpanId, newTraceId, type SpanContext } from './trace-context.ts';

/**
 * Minimal tracer (ADR-0054): spans, parent-based sampling, and a bounded batch queue in front of an exporter.
 * Only allow-listed attributes are recorded, with bounded values, so URLs, API keys and header values can never end up
 * in a trace (ADR-0031's rules apply to traces too).
 */
export type SpanKind = 'server' | 'client' | 'internal';
export type SpanStatus = 'unset' | 'ok' | 'error';

export const ALLOWED_ATTRIBUTES: ReadonlySet<string> = new Set([
  'pulsegate.route',
  'pulsegate.upstream',
  'pulsegate.target',
  'pulsegate.attempt',
  'pulsegate.outcome',
  'http.request.method',
  'http.response.status_class',
  'cache.result',
  'rate_limit.allowed',
]);
const MAX_ATTRIBUTE_VALUE = 64;

export interface FinishedSpan {
  name: string;
  kind: SpanKind;
  context: SpanContext;
  parentSpanId: string | undefined;
  startMs: number;
  endMs: number;
  status: SpanStatus;
  attributes: Record<string, string | number | boolean>;
}

export interface SpanExporter {
  export(spans: readonly FinishedSpan[]): Promise<void>;
  shutdown?(): Promise<void>;
}

export class Span {
  readonly context: SpanContext;
  readonly #tracer: Tracer;
  readonly #name: string;
  readonly #kind: SpanKind;
  readonly #parentSpanId: string | undefined;
  readonly #startMs: number;
  readonly #attributes: Record<string, string | number | boolean> = {};
  #ended = false;

  constructor(
    tracer: Tracer,
    name: string,
    kind: SpanKind,
    context: SpanContext,
    parentSpanId: string | undefined,
    startMs: number,
  ) {
    this.#tracer = tracer;
    this.#name = name;
    this.#kind = kind;
    this.context = context;
    this.#parentSpanId = parentSpanId;
    this.#startMs = startMs;
  }

  setAttribute(key: string, value: string | number | boolean): void {
    if (!this.context.sampled || this.#ended || !ALLOWED_ATTRIBUTES.has(key)) return;
    this.#attributes[key] = typeof value === 'string' ? value.slice(0, MAX_ATTRIBUTE_VALUE) : value;
  }

  end(status: SpanStatus = 'unset'): void {
    if (this.#ended) return;
    this.#ended = true;
    if (!this.context.sampled) return;
    this.#tracer.finish({
      name: this.#name,
      kind: this.#kind,
      context: this.context,
      parentSpanId: this.#parentSpanId,
      startMs: this.#startMs,
      endMs: this.#tracer.nowMs(),
      status,
      attributes: this.#attributes,
    });
  }
}

export interface TracerOptions {
  exporter: SpanExporter;
  /** Share of new traces recorded (parent-based: a remote parent's decision wins). */
  sampleRatio: number;
  random?: () => number;
  now?: () => number;
  maxQueue?: number;
  batchSize?: number;
  flushIntervalMs?: number;
}

export class Tracer {
  readonly #exporter: SpanExporter;
  readonly #ratio: number;
  readonly #random: () => number;
  readonly #now: () => number;
  readonly #maxQueue: number;
  readonly #batchSize: number;
  readonly #queue: FinishedSpan[] = [];
  readonly #timer: NodeJS.Timeout;
  #flushing: Promise<void> = Promise.resolve();
  dropped = 0;

  constructor(options: TracerOptions) {
    this.#exporter = options.exporter;
    this.#ratio = options.sampleRatio;
    this.#random = options.random ?? Math.random;
    this.#now = options.now ?? Date.now;
    this.#maxQueue = options.maxQueue ?? 2048;
    this.#batchSize = options.batchSize ?? 256;
    this.#timer = setInterval(() => {
      void this.flush();
    }, options.flushIntervalMs ?? 1000);
    this.#timer.unref();
  }

  nowMs(): number {
    return this.#now();
  }

  /** `parent` is a remote or local parent; without one a new trace starts, sampled by the ratio. */
  startSpan(name: string, kind: SpanKind, parent?: SpanContext, startMs?: number): Span {
    const sampled = parent === undefined ? this.#random() < this.#ratio : parent.sampled;
    const context: SpanContext = {
      traceId: parent?.traceId ?? newTraceId(),
      spanId: newSpanId(),
      sampled,
    };
    return new Span(this, name, kind, context, parent?.spanId, startMs ?? this.#now());
  }

  finish(span: FinishedSpan): void {
    if (this.#queue.length >= this.#maxQueue) {
      this.dropped++; // bounded: never grow without limit when the collector is slow
      return;
    }
    this.#queue.push(span);
    if (this.#queue.length >= this.#batchSize) void this.flush();
  }

  /** Exports what is queued, one batch at a time. */
  flush(): Promise<void> {
    this.#flushing = this.#flushing.then(async () => {
      while (this.#queue.length > 0) {
        const batch = this.#queue.splice(0, this.#batchSize);
        try {
          await this.#exporter.export(batch);
        } catch {
          this.dropped += batch.length; // tracing must never affect requests
        }
      }
    });
    return this.#flushing;
  }

  async shutdown(): Promise<void> {
    clearInterval(this.#timer);
    await this.flush();
    await this.#exporter.shutdown?.();
  }
}

/** For tests. */
export class InMemoryExporter implements SpanExporter {
  readonly spans: FinishedSpan[] = [];
  export(spans: readonly FinishedSpan[]): Promise<void> {
    this.spans.push(...spans);
    return Promise.resolve();
  }
}
