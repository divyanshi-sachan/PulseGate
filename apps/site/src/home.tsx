/** The landing page and the setup guide's shell. Content only: no sample data, no figures. */
import { REPO } from './content.ts';
import type { Page } from './pages.tsx';
import { MINIMAL } from './snippets.ts';

const HELPS: [title: string, problem: string, answer: string][] = [
  [
    'Keys instead of an open door',
    'Anyone who finds your API can call it.',
    'Each client gets a key. Only its digest is stored, and keys can expire.',
  ],
  [
    'Limits per client',
    'One busy script can starve everyone else.',
    'Token-bucket limits per route and client, shared across instances with Redis.',
  ],
  [
    'Safe response caching',
    'The same read hits your database again and again.',
    'Successful GETs are cached briefly; private responses are never shared.',
  ],
  [
    'Retries that stay bounded',
    'A blip becomes an error, or retries become a storm.',
    'A few jittered retries within one deadline, never for unsafe methods.',
  ],
  [
    'Circuit breakers',
    'A failing service drags its callers down with it.',
    'Calls stop for a moment, then resume when a probe succeeds.',
  ],
  [
    'Metrics, logs and a dashboard',
    'Something is slow and nobody knows where.',
    'Metrics, one log line per request, request ids and a read-only dashboard.',
  ],
];

const STEPS: [title: string, text: string][] = [
  ['Describe your API', 'Write the address of your API and the paths to expose in one YAML file.'],
  [
    'Start the gateway',
    'Build the image once, then run one container next to your service. No database needed.',
  ],
  ['Point clients at it', 'They call port 8080 with their key. Your API code does not change.'],
];

function Diagram() {
  const box = (x: number, y: number, w: number, label: string, kind: string) => (
    <g className={kind}>
      <rect x={x} y={y} width={w} height={44} rx={10} />
      <text x={x + w / 2} y={y + 27} textAnchor="middle">
        {label}
      </text>
    </g>
  );
  return (
    <svg
      className="diagram"
      viewBox="0 0 760 240"
      role="img"
      aria-label="Web, mobile and service clients call PulseGate, which checks keys, limits and cache before calling your APIs."
    >
      <path
        className="wire"
        d="M150 52 C210 52 200 120 250 120 M150 120 H250 M150 188 C210 188 200 120 250 120 M510 120 C560 120 550 52 610 52 M510 120 H610 M510 120 C560 120 550 188 610 188"
      />
      {box(10, 30, 140, 'Web app', 'node')}
      {box(10, 98, 140, 'Mobile app', 'node')}
      {box(10, 166, 140, 'Other services', 'node')}
      <g className="gate">
        <rect x={250} y={40} width={260} height={160} rx={16} />
        <text className="gate-name" x={380} y={74} textAnchor="middle">
          PulseGate
        </text>
        {['key check', 'rate limit', 'cache', 'timeout and retry'].map((label, i) => (
          <text key={label} x={380} y={106 + i * 24} textAnchor="middle">
            {label}
          </text>
        ))}
      </g>
      {box(610, 30, 140, 'Orders API', 'node')}
      {box(610, 98, 140, 'Payments API', 'node')}
      {box(610, 166, 140, 'Any HTTP API', 'node')}
    </svg>
  );
}

export const home: Page = {
  path: '/',
  wide: true,
  title: 'PulseGate: the self-hosted gateway that keeps your APIs reliable',
  description:
    'PulseGate sits in front of your HTTP APIs and adds API keys, rate limits, caching, retries and circuit breakers. Open source and self-hosted.',
  body: (
    <>
      <section className="hero">
        <div className="wrap">
          <p className="eyebrow">Open source · Self-hosted · Apache-2.0</p>
          <h1>Make your upstream APIs reliable</h1>
          <p className="lead">
            PulseGate is a small API gateway that sits in front of your services and takes care of
            keys, rate limits, caching and failures, so your application code does not have to.
          </p>
          <p className="actions">
            <a className="button" href="/get-started/">
              Set it up
            </a>
            <a className="textlink" href="/docs/quickstart/">
              Read the quickstart
            </a>
          </p>
          <div className="hero-code">
            <figure>
              <figcaption>routes.yaml</figcaption>
              <pre tabIndex={0}>
                <code>{MINIMAL}</code>
              </pre>
            </figure>
            <figure>
              <figcaption>Then call your API through the gateway</figcaption>
              <pre tabIndex={0}>
                <code>{'curl -i http://localhost:8080/api/ \\\n  -H "x-api-key: YOUR_KEY"'}</code>
              </pre>
            </figure>
          </div>
          <Diagram />
        </div>
      </section>

      <section className="band">
        <div className="wrap two">
          <h2>What is PulseGate?</h2>
          <div>
            <p>
              An API gateway is one front door for your APIs. Instead of every service writing its
              own authentication, limits and retry logic, requests pass through PulseGate, which
              applies the same rules to all of them and records what happened.
            </p>
            <p>
              You run it on your own machines. It is configured with a plain YAML file, needs no
              database, and uses Redis only if you want limits shared between several instances.
            </p>
          </div>
        </div>
      </section>

      <section>
        <div className="wrap">
          <h2>How it helps</h2>
          <ul className="cards">
            {HELPS.map(([title, problem, answer]) => (
              <li key={title}>
                <h3>{title}</h3>
                <p className="problem">{problem}</p>
                <p>{answer}</p>
              </li>
            ))}
          </ul>
        </div>
      </section>

      <section className="band">
        <div className="wrap">
          <h2>Running in three steps</h2>
          <ol className="steps">
            {STEPS.map(([title, text]) => (
              <li key={title}>
                <h3>{title}</h3>
                <p>{text}</p>
              </li>
            ))}
          </ol>
          <p>
            <a href="/get-started/">The setup guide writes the file and commands for you →</a>
          </p>
        </div>
      </section>

      <section>
        <div className="wrap two">
          <h2>Is it right for you?</h2>
          <div>
            <h3>A good fit</h3>
            <p>
              A handful of HTTP services you run yourself, where you want protection and visibility
              without operating a large platform.
            </p>
            <h3>Not yet</h3>
            <p>
              It does not terminate TLS or handle WebSockets, has no live configuration reload, and
              has no tagged release. <a href="/features/">See every feature and limit</a>.
            </p>
          </div>
        </div>
      </section>

      <section className="closing">
        <div className="wrap">
          <h2>Put it in front of one API today</h2>
          <p className="actions">
            <a className="button" href="/get-started/">
              Set it up
            </a>
            <a className="button ghost" href={REPO}>
              Read the code
            </a>
          </p>
        </div>
      </section>
    </>
  ),
};

export const setup: Page = {
  path: '/get-started/',
  script: 'setup',
  wide: true,
  title: 'Set up PulseGate in front of your API',
  description:
    'Answer a few questions and get your configuration files, API key and commands. Generated in your browser; nothing is sent anywhere.',
  body: (
    <section>
      <div className="wrap wider">
        <h1>Set up PulseGate</h1>
        <p className="lead">
          Answer a few questions. Your files, key and commands are created in this browser; nothing
          is sent anywhere.
        </p>
        <div id="setup-app">
          <noscript>
            <p>
              The guide needs JavaScript. Follow the <a href="/docs/quickstart/">quickstart</a>{' '}
              instead.
            </p>
          </noscript>
        </div>
      </div>
    </section>
  ),
};
