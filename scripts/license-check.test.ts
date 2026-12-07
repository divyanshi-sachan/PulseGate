import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

/** ADR-0060: every package declares Apache-2.0, and the LICENSE file is the Apache-2.0 text. */
const roots = ['apps', 'packages', 'examples'];
const manifests = [
  'package.json',
  ...roots.flatMap((root) =>
    existsSync(root)
      ? readdirSync(root)
          .map((name) => join(root, name, 'package.json'))
          .filter((path) => existsSync(path))
      : [],
  ),
];

describe('license (ADR-0060)', () => {
  it('finds the root manifest and every workspace manifest', () => {
    expect(manifests.length).toBeGreaterThanOrEqual(12);
  });

  it.each(manifests)('%s declares "license": "Apache-2.0"', (path) => {
    const manifest = JSON.parse(readFileSync(path, 'utf8')) as { license?: string };
    expect(manifest.license).toBe('Apache-2.0');
  });

  it('LICENSE is the Apache License, Version 2.0', () => {
    const text = readFileSync('LICENSE', 'utf8');
    expect(text).toContain('Apache License');
    expect(text).toContain('Version 2.0, January 2004');
    expect(text).toContain('END OF TERMS AND CONDITIONS');
    expect(text).toContain('limitations under the License.');
  });
});
