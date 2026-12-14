/**
 * HTML acceptance check for the prerendered site (`pnpm site:check-html`, ADR-0062). It also requires JSON-LD, resolves
 * internal links and rejects claims the evidence rules forbid (ADR-0061).
 *
 * Reads the generated files (no JavaScript is executed, which is the point: this is what a crawler or a no-JS browser
 * sees) and fails when a page lacks the content the product plan requires, or breaks the repo's CSP and privacy rules.
 *
 *   node scripts/check-site-html.ts <dist-dir> [--origin https://example.org]
 *
 * The parser is deliberately small (regular expressions over the serialized HTML, which React's server renderer emits in a
 * regular form). If pages ever contain raw HTML from untrusted sources, switch to parse5.
 */
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { pathToFileURL } from 'node:url';

export interface Issue {
  page: string;
  message: string;
}

export interface PageRule {
  /** Page path, e.g. "/performance/". */
  path: string;
  /** Text that must be present in the rendered body (feature names, commands, numbers' captions, ...). */
  mustContain?: string[];
  /** The page must contain a table with at least this many body rows. */
  minTableRows?: number;
  /** Every `<li>` of the `<ul class="features">` list must end with one of these labels (the Available / Experimental / Planned policy). */
  labelledList?: string[];
}

export interface CheckOptions {
  /** Hosts whose scripts may be loaded (empty by default: no third-party scripts). */
  allowedScriptHosts?: string[];
}

/** Phrases the site must never carry (ADR-0061): there is no evidence behind them. */
export const FORBIDDEN_CLAIMS = [
  /production[- ]ready/i,
  /enterprise[- ]grade/i,
  /battle[- ]tested/i,
  /requests per second in production/i,
];

const attr = (tag: string, name: string): string | undefined =>
  new RegExp(`\\s${name}\\s*=\\s*"([^"]*)"`, 'i').exec(tag)?.[1];

function tags(html: string, name: string): string[] {
  return [...html.matchAll(new RegExp(`<${name}\\b[^>]*>`, 'gi'))].map((m) => m[0]);
}

function textOf(fragment: string): string {
  return fragment
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Checks one generated page. Pure: the unit tests feed it strings. */
export function checkPage(
  page: string,
  html: string,
  rule: PageRule | undefined,
  options: CheckOptions = {},
): Issue[] {
  const issues: Issue[] = [];
  const fail = (message: string): void => {
    issues.push({ page, message });
  };

  // --- head ---------------------------------------------------------------------------------------------------
  const titles = [...html.matchAll(/<title\b[^>]*>([\s\S]*?)<\/title>/gi)];
  if (titles.length === 0) fail('missing <title>');
  else if (titles.length > 1)
    fail(`${String(titles.length)} <title> elements (exactly one expected)`);
  else if (textOf(titles[0]?.[1] ?? '') === '') fail('empty <title>');

  const metas = tags(html, 'meta');
  const description = metas.find((m) => attr(m, 'name')?.toLowerCase() === 'description');
  if (description === undefined) fail('missing meta description');
  else if ((attr(description, 'content') ?? '').trim() === '') fail('empty meta description');

  const canonical = tags(html, 'link').find((l) => attr(l, 'rel')?.toLowerCase() === 'canonical');
  if (canonical === undefined) fail('missing canonical link');
  else if (!(attr(canonical, 'href') ?? '').startsWith('https://'))
    fail('canonical must be an absolute https URL');

  for (const property of ['og:title', 'og:description', 'og:type', 'og:url']) {
    const meta = metas.find((m) => attr(m, 'property') === property);
    if (meta === undefined || (attr(meta, 'content') ?? '').trim() === '') {
      fail(`missing Open Graph tag ${property}`);
    }
  }

  // --- body ---------------------------------------------------------------------------------------------------
  const body = /<body\b[^>]*>([\s\S]*)<\/body>/i.exec(html)?.[1] ?? '';
  const bodyText = textOf(body.replace(/<script\b[\s\S]*?<\/script>/gi, ''));
  if (bodyText === '') fail('empty <body>: nothing is rendered without JavaScript');

  const h1s = [...html.matchAll(/<h1\b[^>]*>([\s\S]*?)<\/h1>/gi)];
  if (h1s.length === 0) fail('missing <h1>');
  else if (h1s.length > 1) fail(`${String(h1s.length)} <h1> elements (exactly one expected)`);
  else if (textOf(h1s[0]?.[1] ?? '') === '') fail('empty <h1>');

  // --- CSP and third parties ------------------------------------------------------------------------------------
  const allowed = new Set(options.allowedScriptHosts ?? []);
  for (const tag of tags(html, 'script')) {
    const src = attr(tag, 'src');
    if (src === undefined) {
      if (!/type\s*=\s*"application\/ld\+json"/i.test(tag))
        fail('inline <script> (strict CSP forbids it)');
      continue;
    }
    const host = /^(?:https?:)?\/\/([^/]+)/i.exec(src)?.[1];
    if (host !== undefined && !allowed.has(host)) fail(`third-party script from ${host}`);
  }
  // An inline <script> has no src, so the regex above sees its opening tag; check bodies of ld+json are not executable.
  if (/<style\b/i.test(html)) fail('inline <style> element (strict CSP forbids it)');
  if (/\sstyle\s*=\s*"/i.test(html)) fail('inline style attribute (strict CSP forbids it)');
  for (const link of tags(html, 'link')) {
    const href = attr(link, 'href');
    if (
      href !== undefined &&
      /^(?:https?:)?\/\//i.test(href) &&
      attr(link, 'rel')?.toLowerCase() !== 'canonical'
    ) {
      fail(`external resource ${href}`);
    }
  }

  if (!/<script type="application\/ld\+json">/i.test(html)) fail('missing JSON-LD');
  for (const claim of FORBIDDEN_CLAIMS) {
    const found = claim.exec(bodyText)?.[0];
    if (found !== undefined) fail(`forbidden claim "${found}"`);
  }

  // --- per-page content -----------------------------------------------------------------------------------------
  if (rule?.mustContain !== undefined) {
    for (const needle of rule.mustContain) {
      if (!bodyText.includes(needle)) fail(`missing required text "${needle}"`);
    }
  }
  if (rule?.minTableRows !== undefined) {
    const tbody = /<tbody\b[^>]*>([\s\S]*?)<\/tbody>/i.exec(html)?.[1];
    const rows = tbody === undefined ? 0 : (tbody.match(/<tr\b/gi) ?? []).length;
    if (!/<table\b/i.test(html)) fail('missing <table>');
    else if (rows < rule.minTableRows)
      fail(`table has ${String(rows)} body rows, expected at least ${String(rule.minTableRows)}`);
  }
  if (rule?.labelledList !== undefined) {
    const list = /<ul class="features">([\s\S]*?)<\/ul>/i.exec(html)?.[1];
    const items =
      list === undefined
        ? []
        : [...list.matchAll(/<li\b[^>]*>([\s\S]*?)<\/li>/gi)].map((m) => textOf(m[1] ?? ''));
    if (items.length === 0) fail('missing feature list');
    for (const item of items) {
      if (!rule.labelledList.some((label) => item.endsWith(label)))
        fail(`list item without a status label: "${item}"`);
    }
  }
  return issues;
}

function htmlFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((entry) => {
    const path = join(dir, entry);
    if (statSync(path).isDirectory()) return htmlFiles(path);
    return entry.endsWith('.html') ? [path] : [];
  });
}

/** Checks a whole build output: every page, sitemap.xml and robots.txt. */
export function checkSite(
  dir: string,
  rules: PageRule[],
  options: CheckOptions & { origin: string },
): Issue[] {
  const issues: Issue[] = [];
  const pages = htmlFiles(dir).map((file) => {
    const rel = relative(dir, file).split(sep).join('/');
    const path = rel === 'index.html' ? '/' : `/${rel.replace(/index\.html$/, '')}`;
    return { path, html: readFileSync(file, 'utf8') };
  });
  for (const rule of rules) {
    if (!pages.some((p) => p.path === rule.path))
      issues.push({ page: rule.path, message: 'page was not generated' });
  }
  for (const { path, html } of pages) {
    issues.push(
      ...checkPage(
        path,
        html,
        rules.find((r) => r.path === path),
        options,
      ),
    );
  }
  const link = /\s(?:href|src)="(\/(?!\/)[^"#?]*)(?:[#?][^"]*)?"/g;
  for (const { path, html } of pages) {
    for (const [, target = ''] of html.matchAll(link)) {
      const file = join(dir, target, target.endsWith('/') ? 'index.html' : '');
      if (!existsSync(file)) issues.push({ page: path, message: `broken internal link ${target}` });
    }
  }
  const sitemap = join(dir, 'sitemap.xml');
  if (!existsSync(sitemap)) issues.push({ page: '/sitemap.xml', message: 'missing sitemap.xml' });
  else {
    const xml = readFileSync(sitemap, 'utf8');
    for (const { path } of pages) {
      if (!xml.includes(`<loc>${options.origin}${path}</loc>`)) {
        issues.push({ page: '/sitemap.xml', message: `does not list ${path}` });
      }
    }
  }
  const robots = join(dir, 'robots.txt');
  if (!existsSync(robots)) issues.push({ page: '/robots.txt', message: 'missing robots.txt' });
  else if (!readFileSync(robots, 'utf8').includes(`Sitemap: ${options.origin}/sitemap.xml`)) {
    issues.push({ page: '/robots.txt', message: 'does not point at the sitemap' });
  }
  return issues;
}

export const SITE_RULES: PageRule[] = [
  {
    path: '/',
    mustContain: [
      'Make your upstream APIs reliable',
      'What is PulseGate?',
      'How it helps',
      'Quickstart',
    ],
  },
  {
    path: '/features/',
    mustContain: ['Rate limiting', 'Redis token leasing', 'Limitations'],
    labelledList: ['Available', 'Experimental', 'Planned'],
  },
  { path: '/architecture/', mustContain: ['Rate limit', 'Circuit breaker', '9091'] },
  {
    path: '/performance/',
    mustContain: [
      'Direct to the upstream versus through the gateway',
      'Cache hit path',
      'Upstream calls with and without request coalescing',
      'single run',
      'Apple M5',
      'Not measured',
    ],
    minTableRows: 6,
  },
  { path: '/roadmap/', mustContain: ['Planned'] },
  { path: '/docs/', mustContain: ['Quickstart'] },
  {
    path: '/docs/quickstart/',
    mustContain: ['docker pull', 'ghcr.io/divyanshi-sachan/pulsegate', 'curl -i'],
  },
  { path: '/docs/configuration/', mustContain: ['PULSEGATE_CONFIG', 'rateLimit'] },
  { path: '/docs/deployment/', mustContain: ['TLS', 'No release is tagged yet'] },
  { path: '/docs/errors/', mustContain: ['CIRCUIT_OPEN', 'UPSTREAM_TIMEOUT'] },
  { path: '/get-started/', mustContain: ['nothing is sent anywhere'] },
  {
    path: '/playground/',
    mustContain: ['There is no public instance', 'Privacy', 'Limits and availability'],
  },
];

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const [dir, flag, origin] = process.argv.slice(2);
  if (dir === undefined)
    throw new Error(
      'usage: node scripts/check-site-html.ts <dist-dir> [--origin https://example.org]',
    );
  const found = checkSite(dir, SITE_RULES, {
    origin: flag === '--origin' && origin !== undefined ? origin : 'https://pulsegate.example',
  });
  for (const issue of found) console.error(`FAIL ${issue.page}: ${issue.message}`);
  if (found.length > 0) {
    console.error(`${String(found.length)} problem(s)`);
    process.exit(1);
  }
  console.log('site HTML check passed');
}
