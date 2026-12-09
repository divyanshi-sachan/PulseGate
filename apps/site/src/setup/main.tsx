/** The interactive part of /get-started/. Everything is generated in the browser; nothing is sent to a server. */
import { useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import {
  BUILD_COMMAND,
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
  const [copied, setCopied] = useState(false);
  const copy = () => {
    void navigator.clipboard.writeText(text).then(() => {
      setCopied(true);
      setTimeout(() => {
        setCopied(false);
      }, 1500);
    });
  };
  return (
    <figure className="file">
      <figcaption>
        <span>{name}</span>
        <span>
          {name.endsWith('.yaml') ? (
            <a href={`data:text/yaml;charset=utf-8,${encodeURIComponent(text)}`} download={name}>
              Download
            </a>
          ) : null}
          <button type="button" onClick={copy}>
            {copied ? 'Copied' : 'Copy'}
          </button>
        </span>
      </figcaption>
      <pre tabIndex={0}>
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

  const text = (key: TextKey, label: string, hint: string) => (
    <label className="field">
      <span>{label}</span>
      <input
        value={answers[key]}
        aria-invalid={wrong[key] !== undefined}
        onChange={(event) => {
          set({ [key]: event.target.value });
        }}
        spellCheck={false}
      />
      <small className={wrong[key] === undefined ? '' : 'wrong'}>{wrong[key] ?? hint}</small>
    </label>
  );
  const number = (key: NumberKey, label: string, hint: string) => (
    <label className="field">
      <span>{label}</span>
      <input
        type="number"
        min={0}
        step="any"
        value={String(answers[key])}
        aria-invalid={wrong[key] !== undefined}
        onChange={(event) => {
          set({ [key]: Number(event.target.value) });
        }}
      />
      <small className={wrong[key] === undefined ? '' : 'wrong'}>{wrong[key] ?? hint}</small>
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
        <h2>1. Your API</h2>
        {text(
          'upstreamUrl',
          'Where your API runs',
          'From Docker, host.docker.internal means this computer.',
        )}
        {text('pathPrefix', 'Path to expose', 'Requests under this path go to your API.')}
        {flag('stripPrefix', 'Remove that path before forwarding')}
        {flag('writes', 'Also allow POST, PUT, PATCH and DELETE')}
        {flag(
          'browser',
          'Pages on another website call it from the browser (lets CORS preflights through)',
        )}
        {flag('forwardAuth', 'My API has its own logins: pass the Authorization header on')}
        {text(
          'testPath',
          'A path to try',
          'A real page of your API, such as /api/books. Empty uses the path above.',
        )}
        <h2>2. Protection</h2>
        {flag('auth', 'Require an API key')}
        {answers.auth
          ? text('clientId', 'Name of the calling app', 'Used in logs and limits.')
          : null}
        {number('capacity', 'Burst size', 'Requests allowed at once, per client.')}
        {number('refillPerSecond', 'Sustained requests per second', 'How fast the burst refills.')}
        <h2>3. Reliability and visibility</h2>
        {flag('retry', 'Retry failed reads once')}
        {number(
          'cacheSeconds',
          'Cache reads for (seconds)',
          '0 turns caching off. Changes you save show up only after this many seconds.',
        )}
        {flag('dashboard', 'Turn on the dashboard (this computer only)')}
      </form>
      <section aria-label="Your files and commands">
        <p role="status">{error}</p>
        {!valid ? (
          <p>Fix the highlighted fields to see your files.</p>
        ) : (
          <>
            <h2>Build the gateway</h2>
            <File name="terminal" text={BUILD_COMMAND} />
            <h2>Save these files in one folder</h2>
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
              </>
            ) : null}
            <h2>Start it, from that folder</h2>
            <File name="terminal" text={runCommand(answers, secrets.adminToken)} />
            <h2>Send a request</h2>
            <File name="second terminal" text={testCommand(answers, secrets.apiKey)} />
            {answers.dashboard ? (
              <>
                <p>
                  Then open <a href="http://127.0.0.1:9090/admin/ui/">127.0.0.1:9090/admin/ui</a>{' '}
                  and paste this token.
                </p>
                <File name="dashboard token" text={secrets.adminToken} />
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
