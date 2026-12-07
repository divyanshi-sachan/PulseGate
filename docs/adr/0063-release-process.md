# ADR-0063: Release process

- **Status:** Accepted (plan; the automation is not implemented yet)
- **Date:** 2026-11-03
- **Source:** Milestone 0, decision R6 (GHCR versioned releases starting at 0.1.0); `docs/plans/phase6.md` D3.

## Decision
- **Versioning:** Semantic Versioning. The first release is **0.1.0**, not 1.0.0, because Experimental features exist and
  configuration and the admin API may still change; before 1.0 a minor version may break compatibility, and the CHANGELOG says so.
- **CHANGELOG discipline:** `CHANGELOG.md` follows Keep a Changelog. Every user-visible change adds a line under
  `[Unreleased]` in the same pull request; a release moves it under the version heading with a date. Features carry the
  label Available or Experimental, and no performance number appears without a link to a committed report.
- **Tags and images (planned):** a tag `vX.Y.Z` triggers CI to run `pnpm check`, the mutation suite and the Docker e2e, then
  publish **multi-arch (amd64 + arm64) images to GHCR** (`gateway` and `mock-upstreams` targets of the existing
  Dockerfile). **This is not implemented yet**; until it is, `docker compose up --build` is the documented path.
- **Workspace packages stay `private`**: nothing is published to npm in 0.1.
- A release is cut by the maintainer, who commits and pushes; Claude never tags or pushes (CLAUDE.md).

## Consequences
The CI release workflow and the GHCR publishing step are a separate change with their own verification. The 0.1.0 heading
in the CHANGELOG is marked unreleased until that tag exists.
