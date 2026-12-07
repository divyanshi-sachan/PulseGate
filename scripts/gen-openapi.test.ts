import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { openApiDocument, OUTPUT } from './gen-openapi.ts';

describe('admin OpenAPI document', () => {
  it('is up to date with the contracts', () => {
    expect(readFileSync(OUTPUT, 'utf8')).toBe(openApiDocument());
  });

  it('describes only GET operations behind the bearer token, with closed response objects', () => {
    const document = JSON.parse(openApiDocument()) as {
      security: unknown;
      paths: Record<string, Record<string, unknown>>;
    };
    expect(Object.keys(document.paths)).toHaveLength(8);
    for (const item of Object.values(document.paths)) expect(Object.keys(item)).toEqual(['get']);
    expect(document.security).toEqual([{ adminToken: [] }]);
    expect(openApiDocument()).toContain('"additionalProperties": false');
    expect(openApiDocument()).not.toContain('sha256');
  });
});
