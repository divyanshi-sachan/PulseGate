# ADR-0069: Requests with a Cookie header bypass the response cache

- **Status:** Accepted
- **Date:** 2026-12-09
- **Source:** real-app trial (SESSION_LOG 2026-12-08): two requests under one API key with different cookies shared an entry.
  Amends ADR-0035 and ADR-0036.

## Decision
- `requestBypassReason` returns `cookie` whenever the request has a `Cookie` header. Cookies are forwarded upstream and
  identify a user, but are forbidden in cache keys, so the response cannot be safely shared. It neither reads, fills nor
  joins single-flight; `x-cache: BYPASS`.
- Guarded by a unit test, a gateway test and mutation `cache-with-cookie`.
- Setup guide: HEAD on read routes, optional unauthenticated `OPTIONS` route for browser preflights (upstream must answer
  CORS), optional `forwarding.authorization`, a real test path, and a note that cached reads lag saved changes.

## Consequences
Cookie-authenticated apps get no caching on those requests; token-authenticated apps are unaffected.
