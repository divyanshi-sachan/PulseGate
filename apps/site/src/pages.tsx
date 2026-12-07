import type { ReactNode } from 'react';
import { features, limitations, listeners, REPO, stages, type Feature } from './content.ts';
import { tables, type Table } from './data.ts';

export interface Page {
  /** Loads the playground script. */
  script?: boolean;
  path: string;
  title: string;
  description: string;
  body: ReactNode;
}

function FeatureList({ items }: { items: Feature[] }) {
  return (
    <ul className="features">
      {items.map((f) => (
        <li key={f.name}>
          <strong>{f.name}.</strong> {f.what}{' '}
          <span className={`label label-${f.label.toLowerCase()}`}>{f.label}</span>
        </li>
      ))}
    </ul>
  );
}

function DataTable({ table }: { table: Table }) {
  return (
    <section>
      <h2>{table.title}</h2>
      <div className="scroll">
        <table>
          <caption>{table.source}</caption>
          <thead>
            <tr>
              {table.head.map((h) => (
                <th key={h} scope="col">
                  {h}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {table.rows.map((row) => (
              <tr key={row.join('|')}>
                {row.map((cell, i) => (
                  <td key={`${String(i)}:${cell}`}>{cell}</td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}

const Code = ({ children }: { children: string }) => (
  <pre>
    <code>{children}</code>
  </pre>
);

const QUICKSTART = `git clone ${REPO}.git
cd PulseGate
docker compose up --build`;

export const pages: Page[] = [
  {
    path: '/',
    title: 'PulseGate: a small self-hosted API gateway',
    description:
      'Self-hosted API gateway with rate limiting, caching, retries and circuit breakers that shows what it did.',
    body: (
      <>
        <h1>Make your upstream APIs reliable</h1>
        <p className="lead">
          A small self-hosted gateway with rate limiting, caching, retries and circuit breakers, and
          a dashboard that shows what it did.
        </p>
        <p>
          <a className="button" href="/docs/quickstart/">
            Quickstart
          </a>{' '}
          <a href="/playground/">About the playground</a>
        </p>
        <p className="flow">Clients → PulseGate → your upstream APIs</p>
        <h2>Problems it handles</h2>
        <dl>
          <dt>Retry storms</dt>
          <dd>Retries are bounded, jittered and stop at the request deadline.</dd>
          <dt>Cache stampedes</dt>
          <dd>Simultaneous misses on one key share a single upstream call.</dd>
          <dt>Limits that double-spend across instances</dt>
          <dd>The shared limiter is one atomic Redis script using the server clock.</dd>
          <dt>A POST sent twice</dt>
          <dd>Non-idempotent methods are not retried automatically.</dd>
        </dl>
        <h2>What it does</h2>
        <FeatureList items={features.filter((f) => f.label === 'Available')} />
        <p>
          <a href="/features/">All features and their status</a>
        </p>
      </>
    ),
  },
  {
    path: '/features/',
    title: 'PulseGate features and their status',
    description:
      'Every PulseGate capability with an Available, Experimental or Planned label, and the limits.',
    body: (
      <>
        <h1>Features</h1>
        <p>
          Available means implemented, tested and on the main branch. No release is tagged yet.
          Experimental features lack repeat measurements or verification against a real external
          system. Planned features do not exist yet.
        </p>
        <FeatureList items={features} />
        <h2>Limitations</h2>
        <ul>
          {limitations.map((l) => (
            <li key={l}>{l}</li>
          ))}
        </ul>
      </>
    ),
  },
  {
    path: '/architecture/',
    title: 'PulseGate architecture',
    description:
      'The request pipeline, the three listeners and which package implements each stage.',
    body: (
      <>
        <h1>Architecture</h1>
        <p>Every request passes these stages in order. Open a stage for details.</p>
        <ol className="pipeline">
          {stages.map((s) => (
            <li key={s.name}>
              <details>
                <summary>{s.name}</summary>
                <p>
                  {s.detail} <code>{s.module}</code>
                </p>
              </details>
            </li>
          ))}
        </ol>
        <h2>Listeners</h2>
        <table>
          <thead>
            <tr>
              <th scope="col">Port</th>
              <th scope="col">Purpose</th>
            </tr>
          </thead>
          <tbody>
            {listeners.map(([port, purpose]) => (
              <tr key={port}>
                <td>{port}</td>
                <td>{purpose}</td>
              </tr>
            ))}
          </tbody>
        </table>
        <p>The hot path never touches a database. Redis and tracing are optional.</p>
      </>
    ),
  },
  {
    path: '/performance/',
    title: 'PulseGate performance: measured results',
    description:
      'Local benchmark results read from committed reports, with environment and what was not measured.',
    body: (
      <>
        <h1>Performance</h1>
        <p>
          Each table is generated from a committed report file. These are single local runs, not
          baselines.
        </p>
        {tables.map((t) => (
          <DataTable key={t.title} table={t} />
        ))}
        <h2>Not measured</h2>
        <ul>
          <li>Single-instance capacity.</li>
          <li>Linux latency or throughput.</li>
          <li>Tracing overhead.</li>
          <li>Anything in production.</li>
        </ul>
        <p>
          <a href={`${REPO}/tree/main/benchmarks`}>Reports and method</a>
        </p>
      </>
    ),
  },
  {
    path: '/roadmap/',
    title: 'PulseGate roadmap',
    description: 'What is built and what is only planned.',
    body: (
      <>
        <h1>Roadmap</h1>
        <h2>Planned</h2>
        <FeatureList items={features.filter((f) => f.label === 'Planned')} />
        <h2>Built, still experimental</h2>
        <FeatureList items={features.filter((f) => f.label === 'Experimental')} />
      </>
    ),
  },
  {
    path: '/docs/',
    title: 'PulseGate documentation',
    description: 'Quickstart, configuration and design decision records for PulseGate.',
    body: (
      <>
        <h1>Documentation</h1>
        <ul>
          <li>
            <a href="/docs/quickstart/">Quickstart</a>
          </li>
          <li>
            <a href={`${REPO}/blob/main/config/routes.example.yaml`}>
              Configuration, with every option commented
            </a>
          </li>
          <li>
            <a href={`${REPO}/blob/main/docs/adr/README.md`}>Design decision records</a>
          </li>
        </ul>
      </>
    ),
  },
  {
    path: '/docs/quickstart/',
    title: 'PulseGate quickstart with Docker',
    description:
      'Run the gateway and two mock upstreams with Docker Compose and send your first requests.',
    body: (
      <>
        <h1>Quickstart</h1>
        <p>You need Docker. This starts the gateway on port 8080 with two mock upstreams.</p>
        <Code>{QUICKSTART}</Code>
        <p>The payments route is public and rate limited:</p>
        <Code>curl -i http://localhost:8080/api/payments/7</Code>
        <p>
          The orders route needs an API key. A local-only demo key is in the{' '}
          <a href={`${REPO}#quickstart-docker`}>README</a>; create your own with{' '}
          <code>pnpm keygen</code>.
        </p>
      </>
    ),
  },
  {
    path: '/playground/',
    title: 'PulseGate live playground',
    description:
      'Run routing, caching, rate limit, retry and circuit breaker scenarios against a real gateway. No public instance yet.',
    script: true,
    body: (
      <>
        <h1>Live playground</h1>
        <p>
          <span className="label label-experimental">Experimental</span> There is no public instance
          yet. Run it yourself with <code>pnpm dev:playground</code>.
        </p>
        <p>
          A real gateway in front of controlled mock upstreams, where you run routing, caching, rate
          limiting, retry and circuit breaker scenarios and see what happened to each request.
        </p>
        <div id="playground-app">
          <noscript>The interactive scenarios need JavaScript.</noscript>
        </div>
        <h2>Limits and availability</h2>
        <p>
          Anonymous sessions of 15 minutes on a limited pool. When the pool is full you are told to
          come back; you are never given another visitor&apos;s state. Best effort, with no
          availability promise.
        </p>
        <h2>Privacy</h2>
        <p>
          No analytics and no third-party scripts. Only fixed scenarios can be run; you cannot send
          your own data.
        </p>
      </>
    ),
  },
];
