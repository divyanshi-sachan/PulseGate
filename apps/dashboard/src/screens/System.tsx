import { useCallback } from 'react';
import { usePoll } from '../api/use-poll.ts';
import { ScreenFrame } from '../app/ScreenFrame.tsx';
import { Badge } from '../charts/StatusBadge.tsx';
import { formatAgo, formatCount } from '../data/format.ts';
import { DocsLink } from './DocsLink.tsx';
import type { ScreenProps } from './types.ts';

/** Version, uptime, listeners, limits and backend health of this instance (ADR-0065). */
export default function System({ api, onUnauthorized }: ScreenProps) {
  const load = useCallback((signal: AbortSignal) => api.system(signal), [api]);
  const poll = usePoll(load, onUnauthorized);
  return (
    <ScreenFrame title="System" poll={poll} envelope={(d) => d}>
      {(data) => {
        const rows: [string, string][] = [
          ['Gateway version', data.version],
          ['Node.js', data.nodeVersion],
          ['Uptime', formatAgo(data.uptimeSeconds * 1000)],
          ...Object.entries(data.listeners).map(([name, listener]): [string, string] => [
            `${name} listener`,
            `${listener.host}:${String(listener.port)}`,
          ]),
          ['Max request body', `${formatCount(data.limits.maxRequestBodyBytes)} bytes`],
          ['Max response body', `${formatCount(data.limits.maxResponseBodyBytes)} bytes`],
          ['Shutdown drain', `${formatCount(data.shutdownTimeoutMs)} ms`],
          [
            'Rate limiting',
            data.rateLimit.target === null
              ? data.rateLimit.mode
              : `${data.rateLimit.mode} (${data.rateLimit.target})`,
          ],
          ['Tracing', data.tracingEnabled ? 'On' : 'Off'],
          ['Routes', formatCount(data.counts.routes)],
          ['Upstreams', formatCount(data.counts.upstreams)],
          ['API clients', formatCount(data.counts.clients)],
        ];
        return (
          <>
            <section className="pg-card pg-panel" aria-labelledby="system-state">
              <div className="pg-panel__header">
                <h2 id="system-state" className="pg-section-title">
                  Instance
                </h2>
                <Badge tone={data.ready ? 'success' : 'warning'}>
                  {data.ready ? 'Ready' : 'Not ready'}
                </Badge>
                {!data.rateLimit.healthy && <Badge tone="danger">Redis unavailable</Badge>}
              </div>
              <dl className="pg-details">
                {rows.map(([term, value]) => (
                  <div key={term}>
                    <dt>{term}</dt>
                    <dd className="pg-mono">{value}</dd>
                  </div>
                ))}
              </dl>
            </section>
            <DocsLink path="docs/adr/0020-admin-authentication.md" />
          </>
        );
      }}
    </ScreenFrame>
  );
}
