# ADR-0060: License and contribution policy

- **Status:** Accepted
- **Date:** 2026-11-03
- **Source:** Milestone 0 (docs/product/UI_IMPLEMENTATION_ROADMAP.md), decision R1 (Apache-2.0, optional DCO).

## Context
The repository had no LICENSE file (and `package.json` said `UNLICENSED`), so by default nobody could legally use, copy or
contribute to it. A public open-source release needs an explicit license and clear contribution rules.

## Decision
- **License: Apache License 2.0**, full canonical text in `LICENSE` (identical to the text published at
  apache.org/licenses/LICENSE-2.0.txt). Chosen over MIT for the explicit patent grant, which matters for infrastructure
  software, and over AGPL-3.0 to keep adoption simple.
- Every `package.json` (root and workspaces) declares `"license": "Apache-2.0"`; `scripts/license-check.test.ts` fails if one does
  not, and a mutation entry proves it.
- **Contributions** are accepted under the same license (inbound = outbound), stated in `CONTRIBUTING.md`. A **DCO sign-off
  (`Signed-off-by`) is optional**, welcome but not required; no CLA.
- `CONTRIBUTING.md` documents setup, `pnpm check`, the ADR workflow, the mutation-entry rule and the no-secrets rule.
- `SECURITY.md`: private reporting through GitHub private vulnerability reporting, supported versions 0.1.x, modest
  response expectations (no SLA, no bounty).
- No `NOTICE` file is added now: the project bundles no third-party Apache-licensed source. Revisit if that changes.

## Consequences
Third-party dependencies keep their own licenses (not audited here). Any later relicensing needs every contributor's consent.
