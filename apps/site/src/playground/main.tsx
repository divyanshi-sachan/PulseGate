/** The interactive part of /playground/, loaded only there. Same origin API, no third-party code, no inline styles. */
import { useCallback, useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import {
  explain,
  problem,
  SCENARIOS,
  totals,
  type Reply,
  type Sample,
  type ScenarioChoice,
} from './model.ts';

interface Upstream {
  id: string;
  breaker: string;
  consecutiveFailures: number;
  targets: { id: string; state: string }[];
}
interface View {
  samples: Sample[];
  upstreams: Upstream[];
  at: number;
}
interface Run {
  key: number;
  scenario: ScenarioChoice;
  replies: Reply[];
}

class ApiError extends Error {}

async function call<T>(method: string, path: string, body?: unknown): Promise<T> {
  const response = await fetch(path, {
    method,
    ...(body === undefined
      ? {}
      : { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }),
  }).catch(() => {
    throw new ApiError('The demo backend is not reachable.');
  });
  const data = (await response.json().catch(() => ({}))) as {
    code?: string;
    retryAfterSeconds?: number;
  };
  if (!response.ok) throw new ApiError(problem(data.code ?? '', data.retryAfterSeconds));
  return data as T;
}

function Playground() {
  const [set, setSet] = useState<{ id: string } | null>(null);
  const [runs, setRuns] = useState<Run[]>([]);
  const [view, setView] = useState<View | null>(null);
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const [backend, setBackend] = useState<'checking' | 'up' | 'down'>('checking');

  useEffect(() => {
    let stopped = false;
    fetch('/api/pool')
      .then(async (response) => {
        const data = (await response.json().catch(() => null)) as unknown;
        if (!stopped) setBackend(response.ok && data !== null ? 'up' : 'down');
      })
      .catch(() => {
        if (!stopped) setBackend('down');
      });
    return () => {
      stopped = true;
    };
  }, []);

  const attempt = useCallback(async (work: () => Promise<void>) => {
    setBusy(true);
    setMessage('');
    try {
      await work();
    } catch (error) {
      setMessage(error instanceof ApiError ? error.message : 'Something went wrong.');
    } finally {
      setBusy(false);
    }
  }, []);

  const start = () =>
    attempt(async () => {
      const created = await call<{ set: { id: string } }>('POST', '/api/session');
      setSet(created.set);
      setRuns([]);
      setView(null);
    });

  const run = (scenario: ScenarioChoice) =>
    attempt(async () => {
      const { results } = await call<{ results: Reply[] }>(
        'POST',
        '/api/session/run',
        scenario.input,
      );
      setRuns((old) => [{ key: Date.now(), scenario, replies: results }, ...old].slice(0, 10));
    });

  useEffect(() => {
    if (set === null) return;
    let stopped = false;
    const poll = () => {
      call<Omit<View, 'at'>>('GET', '/api/session/view')
        .then((next) => {
          if (!stopped) setView({ ...next, at: Date.now() });
        })
        .catch((error: unknown) => {
          if (!stopped && error instanceof ApiError) setMessage(error.message);
        });
    };
    poll();
    const timer = setInterval(poll, 2000);
    return () => {
      stopped = true;
      clearInterval(timer);
    };
  }, [set]);

  const latest = runs[0];
  const last = latest?.replies.at(-1);
  if (backend === 'down' && set === null) {
    return (
      <section aria-label="Playground">
        <h2>Run the playground yourself</h2>
        <p>
          No hosted playground is reachable from this page. It runs on your computer in three steps.
        </p>
        <ol className="steps-list">
          <li>
            Install Node 24, pnpm 11 and Docker, then clone the repository and run{' '}
            <code>pnpm install</code>.
          </li>
          <li>
            Start it with <code>pnpm dev:playground</code>.
          </li>
          <li>
            Open <a href="http://localhost:4100/playground/">localhost:4100/playground/</a>. Stop it
            with <code>pnpm playground:down</code>.
          </li>
        </ol>
      </section>
    );
  }
  return (
    <section aria-label="Playground" aria-busy={busy || backend === 'checking'}>
      <p>
        <button
          type="button"
          className="button"
          onClick={() => void start()}
          disabled={busy || backend === 'checking'}
        >
          {busy
            ? 'Running...'
            : backend === 'checking'
              ? 'Checking...'
              : set === null
                ? 'Start a session'
                : 'Reset: get a fresh sandbox'}
        </button>{' '}
        {set === null ? null : <span>Sandbox {set.id}</span>}
      </p>
      <p role="status">{busy ? 'Running...' : message}</p>
      {set === null ? null : (
        <>
          <h2>Scenarios</h2>
          <div className="scenarios" role="group" aria-label="Scenarios">
            {SCENARIOS.map((scenario) => (
              <button
                type="button"
                key={scenario.id}
                disabled={busy}
                onClick={() => void run(scenario)}
              >
                {scenario.label}
              </button>
            ))}
          </div>
          {latest === undefined || last === undefined ? null : (
            <>
              <h2>What just happened?</h2>
              <p>
                {latest.scenario.label}: {latest.replies.map((r) => r.status).join(', ')}
              </p>
              <dl>
                {explain(last, `${set.id}-${latest.scenario.kind}`).map(([question, answer]) => (
                  <div key={question}>
                    <dt>{question}</dt>
                    <dd>{answer}</dd>
                  </div>
                ))}
              </dl>
            </>
          )}
          {view === null ? null : (
            <>
              <h2>Your sandbox, live</h2>
              <p>Updated {new Date(view.at).toLocaleTimeString()}.</p>
              <table>
                <caption>Counters and upstream state in your sandbox</caption>
                <tbody>
                  {totals(view.samples).map(([label, value]) => (
                    <tr key={label}>
                      <th scope="row">{label}</th>
                      <td>{value}</td>
                    </tr>
                  ))}
                  {view.upstreams.map((u) => (
                    <tr key={u.id}>
                      <th scope="row">{u.id}</th>
                      <td>
                        breaker {u.breaker}; replicas{' '}
                        {u.targets.map((t) => `${t.id} ${t.state}`).join(', ')}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </>
          )}
        </>
      )}
    </section>
  );
}

const root = document.getElementById('playground-app');
if (root !== null) createRoot(root).render(<Playground />);
