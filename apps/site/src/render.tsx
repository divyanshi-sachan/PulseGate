/** Pages to complete HTML documents. Only the setup guide and the playground load a script; every other page ships none. */
import { renderToStaticMarkup } from 'react-dom/server';
import { REPO } from './content.ts';
import { docPages } from './docs.tsx';
import { pages, type Page } from './pages.tsx';

const NAV = [
  ['/features/', 'Features'],
  ['/architecture/', 'How it works'],
  ['/docs/', 'Docs'],
  ['/get-started/', 'Set up'],
] as const;

const FOOTER: [heading: string, links: [href: string, label: string][]][] = [
  [
    'Product',
    [
      ['/features/', 'Features'],
      ['/architecture/', 'How it works'],
      ['/performance/', 'Performance'],
      ['/roadmap/', 'Roadmap'],
    ],
  ],
  [
    'Use it',
    [
      ['/get-started/', 'Set up'],
      ['/docs/quickstart/', 'Quickstart'],
      ['/docs/deployment/', 'Deployment'],
      ['/playground/', 'Playground'],
    ],
  ],
  [
    'Project',
    [
      [REPO, 'GitHub'],
      [`${REPO}/blob/main/LICENSE`, 'Apache-2.0'],
      [`${REPO}/blob/main/SECURITY.md`, 'Security'],
    ],
  ],
];

function DocsLayout({ page }: { page: Page }) {
  const index = docPages.findIndex((d) => d.path === page.path);
  const previous = docPages[index - 1];
  const next = docPages[index + 1];
  return (
    <div className="wrap wider docs">
      <nav aria-label="Documentation">
        {docPages.map((d) => (
          <a key={d.path} href={d.path} aria-current={d.path === page.path ? 'page' : undefined}>
            {d.nav}
          </a>
        ))}
      </nav>
      <article>
        {page.body}
        <p className="pager">
          {previous === undefined ? <span /> : <a href={previous.path}>← {previous.nav}</a>}
          {next === undefined ? <span /> : <a href={next.path}>{next.nav} →</a>}
        </p>
      </article>
    </div>
  );
}

function Content({ page }: { page: Page }) {
  if (page.path.startsWith('/docs/')) return <DocsLayout page={page} />;
  return page.wide === true ? page.body : <div className="wrap narrow">{page.body}</div>;
}

interface Assets {
  css: string;
  scripts: Partial<Record<'playground' | 'setup', string>>;
}

function Document({ page, origin, assets }: { page: Page; origin: string; assets: Assets }) {
  const { css, scripts } = assets;
  const script = page.script === undefined ? undefined : scripts[page.script];
  const url = `${origin}${page.path}`;
  const jsonLd = JSON.stringify({
    '@context': 'https://schema.org',
    '@type': 'SoftwareApplication',
    name: 'PulseGate',
    applicationCategory: 'DeveloperApplication',
    operatingSystem: 'Linux, macOS',
    license: 'https://www.apache.org/licenses/LICENSE-2.0',
    codeRepository: REPO,
  }).replaceAll('<', '\\u003c');
  return (
    <html lang="en">
      <head>
        <meta charSet="utf-8" />
        <meta name="viewport" content="width=device-width, initial-scale=1" />
        <title>{page.title}</title>
        <meta name="description" content={page.description} />
        <link rel="canonical" href={url} />
        <meta property="og:title" content={page.title} />
        <meta property="og:description" content={page.description} />
        <meta property="og:type" content="website" />
        <meta property="og:url" content={url} />
        <link rel="stylesheet" href={css} />
        {script === undefined ? null : <script type="module" src={script} />}
        <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: jsonLd }} />
      </head>
      <body>
        <a className="skip" href="#content">
          Skip to content
        </a>
        <header className="top">
          <div className="wrap wider">
            <a className="brand" href="/">
              <svg viewBox="0 0 24 24" aria-hidden="true">
                <path d="M2 13h4l2-7 4 13 3-9 2 3h5" />
              </svg>
              PulseGate
            </a>
            <nav aria-label="Main">
              {NAV.map(([href, label]) => (
                <a
                  key={href}
                  href={href}
                  aria-current={page.path.startsWith(href) ? 'page' : undefined}
                >
                  {label}
                </a>
              ))}
              <a href={REPO}>GitHub</a>
            </nav>
          </div>
        </header>
        <main id="content">
          <Content page={page} />
        </main>
        <footer>
          <div className="wrap wider">
            {FOOTER.map(([heading, links]) => (
              <div key={heading}>
                <h2>{heading}</h2>
                {links.map(([href, label]) => (
                  <a key={href} href={href}>
                    {label}
                  </a>
                ))}
              </div>
            ))}
          </div>
        </footer>
      </body>
    </html>
  );
}

export function renderSite(
  origin: string,
  css: string,
  scripts: Assets['scripts'] = {},
): { path: string; html: string }[] {
  return pages.map((page) => ({
    path: page.path,
    html: `<!doctype html>${renderToStaticMarkup(<Document page={page} origin={origin} assets={{ css, scripts }} />)}`,
  }));
}
