// Builds the publishable `pulsegate` CLI into dist-publish/pulsegate/ (ADR-0073).
// One ESM file; workspace packages and zod are bundled in. Never publishes anything.
import { build } from 'esbuild';
import { chmod, copyFile, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const out = join(root, 'dist-publish', 'pulsegate');
const publish = join(root, 'packages', 'cli', 'publish');

await rm(out, { recursive: true, force: true });
await mkdir(out, { recursive: true });

await build({
  entryPoints: [join(root, 'packages', 'cli', 'src', 'main.ts')],
  outfile: join(out, 'pulsegate.mjs'),
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node24',
  conditions: ['@pulsegate/source'],
  legalComments: 'none',
  logLevel: 'warning',
  // Bundled CommonJS dependencies (yaml) call require(); ESM has none, so provide one.
  banner: {
    js: "import { createRequire as __pgCreateRequire } from 'node:module';\nconst require = __pgCreateRequire(import.meta.url);",
  },
});

const bundlePath = join(out, 'pulsegate.mjs');
const text = await readFile(bundlePath, 'utf8');
if (!text.startsWith('#!/usr/bin/env node\n')) {
  await writeFile(bundlePath, `#!/usr/bin/env node\n${text}`);
}
await chmod(bundlePath, 0o755);
await copyFile(join(publish, 'package.template.json'), join(out, 'package.json'));
await copyFile(join(publish, 'README.md'), join(out, 'README.md'));
console.log(`wrote ${out}`);
