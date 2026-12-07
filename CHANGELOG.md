# Changelog

All notable changes to this project are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the project adheres to
[Semantic Versioning](https://semver.org/). Before 1.0, minor versions may contain breaking changes.

Feature labels: **Available** = covered by tests and mutations and exercised end to end; **Experimental** = implemented,
with limited evidence (details and evidence links in `docs/product/PRODUCT_DISCOVERY.md` and the ADRs). All performance
figures in the repository are single local runs on one machine (see `benchmarks/reports/`) and are not production claims.

## [Unreleased]

## [0.1.0] - unreleased (first release candidate)

First tagged version. Nothing here is a stability promise; configuration and the admin API may change before 1.0.

### Added
- **Available:** HTTP routing (longest-prefix, method match), streaming reverse proxy with size limits and header hygiene,
  upstreams only from validated configuration.
- **Available:** API-key authentication with SHA-256 key digests, expiry and rotation through the clients file.
- **Available:** token-bucket rate limiting, in memory and in Redis (atomic Lua script, Redis server time), with explicit
  fail-open or fail-closed behaviour; Redis command timeout default 350 ms (ADR-0048).
- **Available:** conservative response cache with TTL, size and entry bounds.
- **Available:** per-route timeouts, bounded retries with jittered backoff (idempotent methods only), per-upstream circuit
  breakers.
- **Available:** Prometheus metrics with bounded labels on the operations listener; read-only admin API and the
  dashboard (Overview, Routes, Upstreams, Cache, Rate limits) behind an admin token.
- **Available once released:** request coalescing for concurrent cache misses (ADR-0050).
- **Experimental:** multiple targets per upstream with load balancing, passive ejection and active health checks
  (ADR-0051).
- **Experimental:** opt-in Redis token leasing (ADR-0053).
- **Experimental:** W3C trace-context propagation and an OTLP exporter, off by default and not yet verified against a
  collector (ADR-0054).
- Docker Compose stacks, a fault-injecting mock upstream, a k6 benchmark suite with report generation from raw files,
  Toxiproxy fault scenarios and a replica failover test (opt-in).
- Apache-2.0 license, CONTRIBUTING and SECURITY policies.

### Known limitations
Per-instance circuit breaker, cache and statistics; static configuration (restart to change); no TLS termination; HTTP/1.1
only; single-instance capacity not measured; no Linux benchmark reports are published.
