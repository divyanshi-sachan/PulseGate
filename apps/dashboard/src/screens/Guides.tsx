import { useCallback } from 'react';
import { usePoll } from '../api/use-poll.ts';
import { ScreenFrame } from '../app/ScreenFrame.tsx';
import { DocsLink } from './DocsLink.tsx';
import type { ScreenProps } from './types.ts';

/** Onboarding steps and copyable requests for this gateway's routes. Assumes the default public port. */
export default function Guides({ api, onUnauthorized }: ScreenProps) {
  const load = useCallback((signal: AbortSignal) => api.routes(signal), [api]);
  const poll = usePoll(load, onUnauthorized);
  return (
    <ScreenFrame title="Guides" poll={poll} envelope={(d) => d}>
      {(data) => (
        <>
          <section className="pg-card pg-panel" aria-labelledby="guide-steps">
            <h2 id="guide-steps" className="pg-section-title">
              First steps
            </h2>
            <ol>
              <li>
                Create a key with <code className="pg-mono">pnpm keygen --client &lt;id&gt;</code>.
              </li>
              <li>Add its digest to the clients file and restart the gateway.</li>
              <li>Send one of the requests below, then open Overview.</li>
            </ol>
          </section>
          <section className="pg-card pg-panel" aria-labelledby="guide-requests">
            <h2 id="guide-requests" className="pg-section-title">
              Requests for your routes
            </h2>
            <p className="pg-hint">Replace the host and port if your public listener differs.</p>
            {data.routes.map((route) => (
              <pre key={route.id} className="pg-code">
                {[
                  `curl -i http://localhost:8080${route.pathPrefix}`,
                  route.methods.includes('GET') ? '' : ` -X ${route.methods[0] ?? 'GET'}`,
                  route.authRequired ? " -H 'X-API-Key: <your key>'" : '',
                ].join('')}
              </pre>
            ))}
          </section>
          <DocsLink path="README.md" />
        </>
      )}
    </ScreenFrame>
  );
}
