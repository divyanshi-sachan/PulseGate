/** The interactive part of /get-started/. Everything is generated in the browser; nothing is sent to a server. */
import { useEffect, useId, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import {
  BUILD_COMMAND,
  PULL_COMMAND,
  clientsYaml,
  DEFAULTS,
  newSecrets,
  problems,
  routesYaml,
  runCommand,
  testCommand,
  type Answers,
  type Secrets,
} from './model.ts';

type TextKey = 'upstreamUrl' | 'pathPrefix' | 'clientId' | 'testPath';
type NumberKey = 'capacity' | 'refillPerSecond' | 'cacheSeconds';
type FlagKey =
  'stripPrefix' | 'writes' | 'auth' | 'retry' | 'dashboard' | 'browser' | 'forwardAuth';

function File({ name, text }: { name: string; text: string }) {
  const [state, setState] = useState('');
  const pre = useRef<HTMLPreElement>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const announce = (message: string) => {
    setState(message);
    clearTimeout(timer.current);
    timer.current = setTimeout(() => {
      setState('');
    }, 2500);
  };
  const copy = () => {
    const fallback = () => {
      const node = pre.current;
      if (node !== null) {
        const range = document.createRange();
        range.selectNodeContents(node);
        const selection = window.getSelection();
        selection?.removeAllRanges();
        selection?.addRange(range);
        node.focus();
      }
      announce('Press Ctrl+C to copy');
    };
    if (typeof navigator.clipboard === 'undefined') {
      fallback();
      return;
    }
    navigator.clipboard.writeText(text).then(() => {
      announce('Copied');
    }, fallback);
  };
  return (
    <figure className="file">
      <figcaption>
        <span>{name}</span>
        <span>
          <span className="copy-state" aria-live="polite">
            {state}
          </span>
          {name.endsWith('.yaml') ? (
            <a href={`data:text/yaml;charset=utf-8,${encodeURIComponent(text)}`} download={name}>
              Download
            </a>
          ) : null}
          <button type="button" onClick={copy}>
            Copy
          </button>
        </span>
      </figcaption>
      <pre tabIndex={0} ref={pre}>
        <code>{text}</code>
      </pre>
    </figure>
  );
}

function Setup() {
  const [answers, setAnswers] = useState<Answers>(DEFAULTS);
  const [secrets, setSecrets] = useState<Secrets | null>(null);
  const [error, setError] = useState('');

  const generate = () => {
    newSecrets().then(setSecrets, () => {
      setError('This browser cannot create keys here. Open the page over https or on localhost.');
    });
  };
  useEffect(generate, []);

  const wrong = problems(answers);
  const set = (change: Partial<Answers>) => {
    setAnswers((old) => ({ ...old, ...change }));
  };

  const prefix = useId();
  const describe = (key: string) => `${prefix}-${key}`;
  const hintOrError = (key: keyof Answers, hint: string) => (
    <small id={describe(key)} className={wrong[key] === undefined ? '' : 'wrong'}>
      {wrong[key] === undefined ? hint : `Error: ${wrong[key]}`}
    </small>
  );
  const text = (key: TextKey, label: string, hint: string) => (
    <label className="field">
      <span>{label}</span>
      <input
        value={answers[key]}
        aria-invalid={wrong[key] !== undefined}
        aria-describedby={describe(key)}
        onChange={(event) => {
          set({ [key]: event.target.value });
        }}
        spellCheck={false}
      />
      {hintOrError(key, hint)}
    </label>
  );
  const number = (key: NumberKey, label: string, hint: string) => (
    <label className="field">
      <span>{label}</span>
      <input
        type="number"
        min={0}
        step="any"
        value={Number.isNaN(answers[key]) ? '' : String(answers[key])}
        aria-invalid={wrong[key] !== undefined}
        aria-describedby={describe(key)}
        onChange={(event) => {
          set({
            [key]: event.target.value.trim() === '' ? Number.NaN : Number(event.target.value),
          });
        }}
      />
      {hintOrError(key, hint)}
    </label>
  );
  const flag = (key: FlagKey, label: string) => (
    <label className="check">
      <input
        type="checkbox"
        checked={answers[key]}
        onChange={(event) => {
          set({ [key]: event.target.checked });
        }}
      />
      <span>{label}</span>
    </label>
  );

  const valid = Object.keys(wrong).length === 0 && secrets !== null;
  return (
    <div className="setup">
      <form
        onSubmit={(event) => {
          event.preventDefault();
        }}
      >
        <h2>Your API</h2>
        {text(
          'upstreamUrl',
          'Where your API runs',
          'From Docker, host.docker.internal means this computer.',
        )}
        {text('pathPrefix', 'Path to expose', 'Requests under this path go to your API.')}
        {text(
          'testPath',
          'A path to try',
          'A real page of your API, such as /api/books. Empty uses the path above.',
        )}
        <fieldset>
          <legend>What to forward</legend>
          {flag('stripPrefix', 'Remove that path before forwarding')}
          {flag('writes', 'Also allow POST, PUT, PATCH and DELETE')}
          {flag(
            'browser',
            'Pages on another website call it from the browser (lets CORS preflights through)',
          )}
          {flag('forwardAuth', 'My API has its own logins: pass the Authorization header on')}
        </fieldset>
        <h2>Protection</h2>
        <fieldset>
          <legend>Access</legend>
          {flag('auth', 'Require an API key')}
        </fieldset>
        {answers.auth
          ? text('clientId', 'Name of the calling app', 'Used in logs and limits.')
          : null}
        {number(
          'capacity',
          'Max requests in a burst',
          'How many requests one client can send at once before being slowed down.',
        )}
        {number(
          'refillPerSecond',
          'Requests per second per client (steady)',
          'The long-run rate each client may keep up; the burst above refills at this speed.',
        )}
        <h2>Reliability and visibility</h2>
        {number(
          'cacheSeconds',
          'Cache reads for (seconds)',
          'Repeat GET requests within this many seconds are answered without calling your API; saved changes appear after that time. 0 turns caching off.',
        )}
        <fieldset>
          <legend>Options</legend>
          {flag('retry', 'Retry failed reads once')}
          {flag('dashboard', 'Turn on the dashboard (this computer only)')}
        </fieldset>
      </form>
      <section aria-label="Your files and commands">
        <p role="status">{error}</p>
        {!valid ? (
          <p>Fix the highlighted fields to see your files.</p>
        ) : (
          <>
            <h2>1. Get the gateway</h2>
            <p>Needs Docker. This downloads the published image.</p>
            <File name="terminal" text={PULL_COMMAND} />
            <details>
              <summary>Or build it from source (needs git; about a minute)</summary>
              <File name="terminal" text={BUILD_COMMAND} />
              <p>Then replace the image name in the command below with pulsegate.</p>
            </details>
            <h2>2. Save these files in one folder</h2>
            <File name="routes.yaml" text={routesYaml(answers)} />
            {answers.auth ? (
              <>
                <File name="clients.yaml" text={clientsYaml(answers, secrets.apiKeySha256)} />
                <p className="note">
                  Your API key is below. It is shown only here: store it now. The file holds only
                  its digest.
                </p>
                <File name="API key" text={secrets.apiKey} />
                <button type="button" onClick={generate}>
                  New key
                </button>
                <p className="hint">
                  New key replaces the key above and the digest in clients.yaml, so save both again.
                  The key you had stops working.
                </p>
              </>
            ) : null}
            <h2>3. Start it, from that folder</h2>
            <File name="terminal" text={runCommand(answers, secrets.adminToken)} />
            <h2>4. Send a request</h2>
            <File name="second terminal" text={testCommand(answers, secrets.apiKey)} />
            <p>
              Expect <strong>200</strong> with <code>X-RateLimit</code> headers;{' '}
              <strong>401</strong> means a wrong key; <strong>502</strong> means the gateway cannot
              reach your API. See <a href="/docs/errors/">every error and what to do</a>.
            </p>
            {answers.dashboard ? (
              <>
                <p>
                  Then open <a href="http://127.0.0.1:9090/admin/ui/">127.0.0.1:9090/admin/ui</a>{' '}
                  and paste this token.
                </p>
                <File name="dashboard token" text={secrets.adminToken} />
                <p className="hint">Never expose port 9090 beyond this computer.</p>
              </>
            ) : null}
          </>
        )}
      </section>
    </div>
  );
}

const root = document.getElementById('setup-app');
if (root !== null) createRoot(root).render(<Setup />);
