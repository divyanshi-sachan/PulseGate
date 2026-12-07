import { useCallback } from 'react';
import { usePoll } from '../api/use-poll.ts';
import { ScreenFrame } from '../app/ScreenFrame.tsx';
import { DocsLink } from './DocsLink.tsx';
import type { ScreenProps } from './types.ts';

const SECTIONS = [
  ['server', 'Server'],
  ['rateLimit', 'Rate limiting'],
  ['responseCache', 'Response cache'],
  ['tracing', 'Tracing'],
  ['upstreams', 'Upstreams'],
  ['routes', 'Routes'],
] as const;

/** The resolved configuration with defaults applied, allowlisted by the admin API (ADR-0065). Read-only. */
export default function Configuration({ api, onUnauthorized }: ScreenProps) {
  const load = useCallback((signal: AbortSignal) => api.config(signal), [api]);
  const poll = usePoll(load, onUnauthorized);
  return (
    <ScreenFrame title="Configuration" poll={poll} envelope={(d) => d}>
      {(data) => (
        <>
          <p className="pg-hint">
            Read-only. Change the YAML file, check it with{' '}
            <code className="pg-mono">pulsegate validate</code> and restart the gateway.
          </p>
          {SECTIONS.map(([key, title]) => (
            <section key={key} className="pg-card pg-panel" aria-labelledby={`config-${key}`}>
              <h2 id={`config-${key}`} className="pg-section-title">
                {title}
              </h2>
              <pre className="pg-code">{JSON.stringify(data[key], null, 2)}</pre>
            </section>
          ))}
          <DocsLink path="config/routes.example.yaml" />
        </>
      )}
    </ScreenFrame>
  );
}
