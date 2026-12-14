const LOOPBACK = new Set(['127.0.0.1', '::1', 'localhost']);

/** Startup warning (ADR-0070): non-loopback bind with TRUST_PROXY unset, so every visitor may share the proxy's address. */
export function proxyTrustWarning(
  host: string,
  trustProxy: string | undefined,
): string | undefined {
  if (trustProxy !== undefined && trustProxy !== '') return undefined;
  if (LOOPBACK.has(host)) return undefined;
  return `TRUST_PROXY is unset while listening on ${host}: behind a reverse proxy all visitors share one address and per-address quotas apply to them together; set TRUST_PROXY to the proxy address(es)`;
}
