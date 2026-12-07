# Security policy

## Supported versions

| Version | Supported |
|---|---|
| 0.1.x | yes |
| earlier | no |

PulseGate is pre-1.0; only the latest 0.1.x release receives fixes.

## Reporting a vulnerability

Please report privately, not in a public issue. Use GitHub's private vulnerability reporting for this repository:
<https://github.com/divyanshi-sachan/PulseGate/security/advisories/new>

Include what you found, how to reproduce it, the version or commit, and the impact you expect. Please do not test against
systems you do not own.

## What to expect

This is a small, volunteer-maintained project. We aim to acknowledge a report within about a week, and to tell you what we
plan to do. There is no guaranteed fix time or bug bounty. We will credit reporters who want credit, and publish an advisory
and a CHANGELOG entry when a fix ships.

## Scope notes

The security model (listeners, admin token, key digests, SSRF and header rules) is documented in the ADRs, in particular
ADR-0013, 0019, 0020, 0021, 0022 and 0031. The demo keys and tokens in the examples are public and local-only; using them
anywhere else is not a vulnerability in PulseGate.
