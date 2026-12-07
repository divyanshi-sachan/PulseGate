import { useCallback } from 'react';
import { usePoll } from '../api/use-poll.ts';
import { EmptyState, ScreenFrame } from '../app/ScreenFrame.tsx';
import { Badge } from '../charts/StatusBadge.tsx';
import { DocsLink } from './DocsLink.tsx';
import type { ScreenProps } from './types.ts';

/** Which clients and key ids exist (ADR-0065). Read-only: keys are created offline with `pnpm keygen`. */
export default function Keys({ api, onUnauthorized }: ScreenProps) {
  const load = useCallback((signal: AbortSignal) => api.clients(signal), [api]);
  const poll = usePoll(load, onUnauthorized);
  return (
    <ScreenFrame title="Keys" poll={poll} envelope={(d) => d}>
      {(data) => (
        <>
          <p className="pg-hint">
            Keys cannot be created or revoked here. Run{' '}
            <code className="pg-mono">pnpm keygen --client &lt;id&gt;</code>, add the digest to the
            clients file and restart the gateway.
          </p>
          {data.clients.length === 0 ? (
            <EmptyState title="No clients file loaded">
              Routes that require authentication need one (PULSEGATE_CLIENTS).
            </EmptyState>
          ) : (
            <div className="pg-card pg-table-wrap">
              <table className="pg-table">
                <caption className="pg-visually-hidden">API clients and their key ids</caption>
                <thead>
                  <tr>
                    <th scope="col">Client</th>
                    <th scope="col">Status</th>
                    <th scope="col">Key</th>
                    <th scope="col">Expires</th>
                  </tr>
                </thead>
                <tbody>
                  {data.clients.flatMap((client) =>
                    client.keys.map((key) => (
                      <tr key={`${client.id}/${key.id}`}>
                        <td className="pg-mono">{client.id}</td>
                        <td>
                          <Badge tone={client.enabled ? 'success' : 'neutral'}>
                            {client.enabled ? 'Enabled' : 'Disabled'}
                          </Badge>
                        </td>
                        <td className="pg-mono">{key.id}</td>
                        <td>{key.expiresAt ?? 'Never'}</td>
                      </tr>
                    )),
                  )}
                </tbody>
              </table>
            </div>
          )}
          <DocsLink path="docs/adr/0031-api-clients-and-keys.md" />
        </>
      )}
    </ScreenFrame>
  );
}
