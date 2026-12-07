# ADR-0054: Distributed tracing and opt-in request IDs

- **Status:** Accepted (implemented; the on/off overhead measurement from the plan has **not been run**)
- **Date:** 2026-10-31
- **Source:** the 2026-10-31 audit (no tracing) and `docs/plans/portfolio-improvements.md` §5, D3 (OpenTelemetry spans) and D4 (request IDs).
- **Amends:** ADR-0026 (new `tracing` section and `server.acceptRequestId`).

## Decision
- **Off by default.** Tracing is enabled by `tracing.enabled: true`, by `tracing.endpoint`, or by the
  `OTEL_EXPORTER_OTLP_ENDPOINT` environment variable (which overrides `tracing.endpoint`). Enabled without an endpoint still
  propagates context and logs trace IDs but exports nothing. When off there is no tracer object: no span work, no
  `traceparent` added to responses, and a client's own `traceparent` passes through to the upstream unchanged, as before.
- **Deviation from D3, recorded here:** the plan said "OpenTelemetry API, SDK and OTLP/HTTP exporter". The spans are
  **OpenTelemetry-compatible but implemented in-tree** (`apps/gateway/src/tracing/`: W3C Trace Context, a tracer with
  parent-based sampling, a bounded batch queue and a hand-written OTLP/HTTP **JSON** exporter), because it adds no
  dependency to the lockfile or the supply-chain policy, keeps the hot-path cost and the attribute allow-list under our
  control, and is small enough to explain. The wire format is OTLP, so Jaeger and any collector accept it. Swapping in
  the OTel SDK later only replaces `tracer.ts` and `otlp.ts`.
- **Propagation:** an inbound `traceparent` is accepted only if it is exactly version `00`, lowercase hex, non-zero ids,
  and the header appears once; anything else is ignored and a new trace starts. The server span is its child. **Each upstream
  attempt has its own client span, and the upstream receives that span's ID as parent** (never the client's span ID, never
  the server span's); retries are sibling spans. `tracestate` passes through untouched if it is printable ASCII and at
  most 512 bytes, otherwise it is dropped. Responses (including errors) carry `traceparent` of the server span, only when
  tracing is on.
- **Spans:** `gateway.request` (server), `gateway.rate_limit`, `gateway.cache` (`cache.result` = hit/miss/bypass/coalesced),
  `gateway.upstream.attempt` (client). An attempt span ends when the response **headers** arrive (or the attempt fails), not
  when the body finishes.
- **Attributes are an allow-list** (`pulsegate.route|upstream|target|attempt|outcome`, `http.request.method`,
  `http.response.status_class`, `cache.result`, `rate_limit.allowed`), values cut to 64 characters. URLs, query strings,
  header values and key material cannot be recorded (ADR-0031's rules apply to traces).
- **Sampling:** parent-based; a new trace is sampled with probability `tracing.sampleRatio` (default 1). Unsampled spans
  still carry ids (and `traceparent` flag `00`) but are never queued.
- **Bounded:** the export queue holds 2,048 spans; beyond that spans are dropped and counted. A failing collector never
  affects a request; shutdown flushes the queue.
- **Logs:** the `request completed` line gains `traceId` and `spanId` when tracing is on.
- **Request IDs (D4):** `server.acceptRequestId` (default `false`). When true, a client `X-Request-ID` matching
  `^[A-Za-z0-9._-]{8,64}$` becomes the request ID (so it appears in responses, logs, the upstream header and error
  bodies); anything else is replaced by a generated `req_…` ID. Whenever a client sent a header that was not adopted, the
  log line carries it as `clientRequestId` (printable ASCII, cut to 64 characters; otherwise `(non-printable)`).
- **Demo:** `docker-compose.tracing.yml` (Jaeger all-in-one 1.76.0, UI on 127.0.0.1:16686). The mock upstream already echoes
  the request headers, so the `traceparent` it received is visible in a response body.

## Verified
- 25 unit tests (traceparent parse/format with 14 invalid forms, tracestate bounds, sampling, the attribute allow-list,
  bounded queue, once-only `end`, OTLP JSON encoding), 10 socket tests with an in-memory exporter (the span tree for a miss
  and a hit, inbound trace continuation with `tracestate`, an invalid inbound header, retry-then-success sibling spans, a
  rate-limit rejection, no URL/key in attributes, log fields, tracing off, both request-ID modes), 2 config tests.
- 6 mutations, all caught: the upstream getting the client's traceparent, all-zero ids accepted, unrestricted attributes,
  tracing on without opt-in, request IDs adopted by default, unbounded `tracestate`.
- **Not done:** a real OTLP export to Jaeger was not run in this session (the encoding is unit-tested, the HTTP post is
  not), and the K1 overhead comparison (tracing off vs on at ratio 1.0 vs 0.01) was not measured; no overhead figure is
  claimed.
