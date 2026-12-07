/**
 * Static prerender (ADR-0062): Vite compiles the renderer, then every page is written as plain HTML plus one hashed
 * stylesheet, sitemap.xml and robots.txt. `SITE_ORIGIN` sets canonical URLs (the domain is not chosen yet).
 */
import react from '@vitejs/plugin-react';
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { build } from 'vite';

const root = join(import.meta.dirname, '..');
const out = join(root, 'dist');
const ssrOut = join(root, 'node_modules', '.site-ssr');
const origin = process.env['SITE_ORIGIN'] ?? 'https://pulsegate.example';

await build({
  root,
  configFile: false,
  logLevel: 'warn',
  plugins: [react()],
  build: { ssr: join(root, 'src', 'render.tsx'), outDir: ssrOut, emptyOutDir: true },
});
const { renderSite } = (await import(pathToFileURL(join(ssrOut, 'render.js')).href)) as {
  renderSite: (origin: string, css: string) => { path: string; html: string }[];
};

const css = [join(root, '../../packages/design/src/tokens.css'), join(root, 'src/site.css')]
  .map((file) => readFileSync(file, 'utf8'))
  .join('\n');
const cssPath = `/assets/site.${createHash('sha256').update(css).digest('hex').slice(0, 8)}.css`;

rmSync(out, { recursive: true, force: true });
mkdirSync(join(out, 'assets'), { recursive: true });
writeFileSync(join(out, cssPath), css);
const pages = renderSite(origin, cssPath);
for (const page of pages) {
  mkdirSync(join(out, page.path), { recursive: true });
  writeFileSync(join(out, page.path, 'index.html'), page.html);
}
const urls = pages.map((p) => `  <url><loc>${origin}${p.path}</loc></url>`).join('\n');
writeFileSync(
  join(out, 'sitemap.xml'),
  `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls}\n</urlset>\n`,
);
writeFileSync(join(out, 'robots.txt'), `User-agent: *\nAllow: /\nSitemap: ${origin}/sitemap.xml\n`);
rmSync(ssrOut, { recursive: true, force: true });
console.log(`prerendered ${String(pages.length)} pages to ${out}`);
