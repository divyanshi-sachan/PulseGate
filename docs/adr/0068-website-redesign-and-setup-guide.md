# ADR-0068: Website redesign, documentation pages and browser setup guide

- **Status:** Accepted (implemented, not deployed)
- **Date:** 2026-12-07
- **Source:** owner's request; design rules in `.claude/skills/aesthetic-ui-ux`. Amends ADR-0061 and ADR-0062.

## Decision
- The landing page says what PulseGate is, how it helps, how to start and what it does not do. It shows no sample data,
  figures or status chips; it still names only Available capabilities. The labelled lists stay on Features and Roadmap.
- Documentation is seven prerendered pages. Error codes are typed against the registry and every YAML example is
  validated against the real schema in a test.
- `/get-started/` generates routes, clients file, key, admin token and commands in the browser; nothing is sent. A test
  validates its output for every option combination. It is the second page that loads a script.
- Playground, Performance and Roadmap move from the header to the footer. `pnpm site:preview` serves the site locally.
