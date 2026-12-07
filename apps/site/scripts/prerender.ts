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
  renderSite: (
    origin: string,
    css: string,
    scripts: Record<string, string>,
  ) => { path: string; html: string }[];
};

const css = [join(root, '../../packages/design/src/tokens.css'), join(root, 'src/site.css')]
  .map((file) => readFileSync(file, 'utf8'))
  .join('\n');
const cssPath = `/assets/site.${createHash('sha256').update(css).digest('hex').slice(0, 8)}.css`;

rmSync(out, { recursive: true, force: true });
mkdirSync(join(out, 'assets'), { recursive: true });
writeFileSync(join(out, cssPath), css);
async function bundle(name: string): Promise<string> {
  const client = await build({
    root,
    configFile: false,
    logLevel: 'warn',
    plugins: [react()],
    define: { 'process.env.NODE_ENV': '"production"' },
    build: {
      write: false,
      modulePreload: false,
      rolldownOptions: { input: join(root, `src/${name}/main.tsx`) },
    },
  });
  const outputs = (Array.isArray(client) ? client : [client]).flatMap((result) =>
    'output' in result ? result.output : [],
  );
  const entry = outputs.find((file) => file.type === 'chunk' && file.isEntry);
  if (entry?.type !== 'chunk') throw new Error(`the ${name} script was not built`);
  const path = `/assets/${name}.${createHash('sha256').update(entry.code).digest('hex').slice(0, 8)}.js`;
  writeFileSync(join(out, path), entry.code);
  return path;
}
const pages = renderSite(origin, cssPath, {
  playground: await bundle('playground'),
  setup: await bundle('setup'),
});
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
