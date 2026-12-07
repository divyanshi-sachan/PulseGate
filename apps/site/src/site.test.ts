import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { checkPage, checkSite, SITE_RULES } from '../../../scripts/check-site-html.ts';
import report from '../../../benchmarks/reports/20261024T105735Z-apple-m5-full.json';
import { parseClients, parseConfigText } from '@pulsegate/config';
import { parse } from 'yaml';
import { features } from './content.ts';
import { renderSite } from './render.tsx';
import { CLIENTS, FULL_ROUTE, MINIMAL, REDIS } from './snippets.ts';

/** The rendered site passes the same check CI runs on the build output, and the check can fail (ADR-0062). */
const ORIGIN = 'https://pulsegate.example';
const pages = renderSite(ORIGIN, '/assets/site.css');
const html = (path: string): string => pages.find((p) => p.path === path)?.html ?? '';

const dir = mkdtempSync(join(tmpdir(), 'site-'));
afterAll(() => {
  rmSync(dir, { recursive: true, force: true });
});

function write(): string {
  mkdirSync(join(dir, 'assets'), { recursive: true });
  writeFileSync(join(dir, 'assets/site.css'), '');
  for (const page of pages) {
    mkdirSync(join(dir, page.path), { recursive: true });
    writeFileSync(join(dir, page.path, 'index.html'), page.html);
  }
  const urls = pages.map((p) => `<url><loc>${ORIGIN}${p.path}</loc></url>`).join('');
  writeFileSync(join(dir, 'sitemap.xml'), `<urlset>${urls}</urlset>`);
  writeFileSync(join(dir, 'robots.txt'), `Sitemap: ${ORIGIN}/sitemap.xml\n`);
  return dir;
}

describe('prerendered site', () => {
  it('passes the HTML, SEO, CSP, link and claim checks', () => {
    expect(checkSite(write(), SITE_RULES, { origin: ORIGIN })).toEqual([]);
  });

  it('reports a broken internal link', () => {
    const out = write();
    rmSync(join(out, 'roadmap'), { recursive: true });
    const messages = checkSite(out, SITE_RULES, { origin: ORIGIN }).map((i) => i.message);
    expect(messages).toContain('broken internal link /roadmap/');
  });

  it.each([
    ['a missing heading', /<h1[\s\S]*?<\/h1>/, '', 'missing <h1>'],
    ['a missing description', 'name="description"', 'name="x"', 'missing meta description'],
    ['missing JSON-LD', 'application/ld+json', 'text/plain', 'missing JSON-LD'],
    [
      'an unsupported claim',
      '</main>',
      '<p>Production-ready</p></main>',
      'forbidden claim "Production-ready"',
    ],
    [
      'an inline style',
      '<main ',
      '<main style="a:b" ',
      'inline style attribute (strict CSP forbids it)',
    ],
  ])('fails on %s', (_name, find, replace, message) => {
    const found = checkPage('/', html('/').replace(find, replace), undefined);
    expect(found.map((i) => i.message)).toContain(message);
  });

  it('shows the figures of the source report', () => {
    for (const name of ['k0-r500', 'k1-r500', 'k4-cache']) {
      const scenario = report.scenarios.find((s) => s.name === name);
      expect(html('/performance/')).toContain(
        `<td>${scenario?.latencyMs.p99.toFixed(2) ?? 'x'}</td>`,
      );
    }
  });

  it('keeps experimental and planned features off the home page', () => {
    for (const feature of features.filter((f) => f.label !== 'Available')) {
      expect(html('/')).not.toContain(feature.name);
    }
  });

  it('shows only configuration the gateway accepts', () => {
    for (const yaml of [MINIMAL, FULL_ROUTE, REDIS]) {
      expect(() => parseConfigText(yaml, 'yaml')).not.toThrow();
    }
    expect(() => parseClients(parse(CLIENTS))).not.toThrow();
  });

  it('ships no executable script', () => {
    for (const page of pages) {
      expect(page.html.match(/<script(?! type="application\/ld\+json")/g)).toBeNull();
    }
  });
});
