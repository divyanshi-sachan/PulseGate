const REPO = 'https://github.com/divyanshi-sachan/PulseGate/blob/main/';

/** A link to the repository document behind a screen; there is no hosted documentation site yet. */
export function DocsLink({ path }: { path: string }) {
  return (
    <p className="pg-hint">
      <a href={`${REPO}${path}`} target="_blank" rel="noreferrer">
        Documentation
      </a>
    </p>
  );
}
