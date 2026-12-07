/** Pages to complete HTML documents. The site ships no JavaScript: what is written here is what a browser runs. */
import { renderToStaticMarkup } from 'react-dom/server';
import { REPO } from './content.ts';
import { pages, type Page } from './pages.tsx';

const NAV = [
  ['/features/', 'Features'],
  ['/architecture/', 'Architecture'],
  ['/performance/', 'Performance'],
  ['/playground/', 'Playground'],
  ['/docs/', 'Docs'],
  ['/roadmap/', 'Roadmap'],
] as const;

function Document({ page, origin, css }: { page: Page; origin: string; css: string }) {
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
        <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: jsonLd }} />
      </head>
      <body>
        <header>
          <a className="brand" href="/">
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
        </header>
        <main>{page.body}</main>
        <footer>
          <a href={`${REPO}/blob/main/LICENSE`}>Apache-2.0</a>
        </footer>
      </body>
    </html>
  );
}

export function renderSite(origin: string, css: string): { path: string; html: string }[] {
  return pages.map((page) => ({
    path: page.path,
    html: `<!doctype html>${renderToStaticMarkup(<Document page={page} origin={origin} css={css} />)}`,
  }));
}
