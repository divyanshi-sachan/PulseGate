# Contributing to PulseGate

Thanks for helping. PulseGate is a small, self-hostable API gateway; changes are accepted when they are tested,
observable and explainable. By contributing you agree that your contribution is licensed under the
[Apache License 2.0](LICENSE).

## Setup

Requires Node.js 24 or newer and pnpm 11.

```bash
pnpm install
pnpm check      # format check, lint, typecheck and all tests: run before every commit
```

Some tests use a real Redis through Testcontainers and need Docker. Without Docker they are skipped locally; CI
fails instead of skipping. To get the CI behaviour:

```bash
REQUIRE_REDIS_TESTS=1 pnpm check
```

Useful commands: `pnpm test` (all tests), `pnpm vitest run packages/cache` (one package), `pnpm build`,
`pnpm test:mutations` (see below), `pnpm test:e2e` (Docker and Playwright). The README lists the rest.

## How decisions are recorded (ADRs)

Any choice a later contributor could make differently (schema shape, default value, header name, algorithm detail, error
code, library) gets an Architecture Decision Record in `docs/adr/`, copied from `docs/adr/0000-template.md`, numbered in
sequence and listed in `docs/adr/README.md`. A change that departs from an existing ADR or a spec says so in a new ADR. An
accepted ADR overrides the specification documents. Gaps you find go in `docs/context/OPEN_QUESTIONS.md` with a proposed
default.

## Tests and mutation entries

- Every component ships unit tests for its failure behaviour. Tests use injected clocks and randomness, not sleeps (the
  only exception is real-Redis tests, which use the Redis server clock).
- **Every new guarantee gets an entry in `scripts/mutation-check.ts`**: re-introduce the bug it prevents and require the
  tests to go red. Run one entry with `pnpm test:mutations <id-fragment>`. CI runs the whole suite.
- Benchmarks: never write a number that was not measured. Reports are generated from raw files by
  `scripts/bench-report.ts`; record hardware, versions, configuration and workload.
- When you change configuration, update the schema, ADR-0026, `config/routes.example.yaml` and the defaults test together.

## No secrets

Never commit real API keys, tokens, passwords or their digests, `.env` files or credentials. Examples use clearly
labelled local-only values. The gateway never logs, labels or caches keys or authorization headers; keep it that way.
Report vulnerabilities privately, see [SECURITY.md](SECURITY.md).

## Commits and pull requests

- Small, focused commits with a descriptive subject line; explain *why* in the body.
- If an AI assistant helped write the change, keep the `Co-Authored-By:` trailer it adds, so authorship stays honest.
- Run `pnpm check` (and `pnpm test:mutations` for new guarantees) before opening a pull request, and describe what you
  verified.

### Sign-off (optional)

A Developer Certificate of Origin sign-off is welcome but **not required**: add `Signed-off-by: Your Name <you@example.com>`
(`git commit -s`) to certify that you wrote the change or have the right to submit it under the project's license.
