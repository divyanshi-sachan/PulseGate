import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadClientsFile, parseConfigText } from '@pulsegate/config';
import { describe, expect, it } from 'vitest';
import { generate, shapeOf } from './gen-sandbox-config.ts';

/** Milestone 0 item B: generated sandbox configs are valid, disjoint, deterministic and match their manifest. */
const SIZES = [1, 12, 24, 48] as const;

/** The clients file goes through the gateway's own loader, from a temp file. */
async function loadClients(text: string) {
  const path = join(mkdtempSync(join(tmpdir(), 'gen-sandbox-')), 'clients.yaml');
  writeFileSync(path, text);
  return loadClientsFile(path);
}

describe.each(SIZES)('generated sandbox config for %i sets', async (sets) => {
  const out = generate({ sets, seed: 'test-seed' });
  const config = parseConfigText(out.routesYaml, 'yaml');
  const clients = await loadClients(out.clientsYaml);

  it('passes parseConfig and parseClients', () => {
    expect(config.routes).toHaveLength(sets * 5);
    expect(config.upstreams).toHaveLength(sets * 2);
    expect(clients.clients).toHaveLength(sets);
  });

  it('gives every set exactly 5 routes, 2 upstreams, 4 targets, 1 client', () => {
    expect(out.manifest.sets).toHaveLength(sets);
    for (const set of out.manifest.sets) {
      expect(set.routes).toHaveLength(5);
      expect(set.upstreams).toHaveLength(2);
      expect(set.targets).toHaveLength(4);
      expect(set.client).toBe(`${set.id}-client`);
    }
  });

  it('shares no id between sets, in the manifest or in the config', () => {
    const manifestIds = out.manifest.sets.flatMap((s) => [
      ...s.routes,
      ...s.upstreams,
      s.client,
      s.pathPrefix,
    ]);
    expect(new Set(manifestIds).size).toBe(manifestIds.length);
    const prefixes = config.routes.map((r) => r.pathPrefix);
    expect(new Set(prefixes).size).toBe(prefixes.length);
  });

  it('has no health check on any lane upstream, and no ejection beyond the specified settings', () => {
    for (const upstream of config.upstreams) {
      expect(upstream.healthCheck).toBeUndefined();
    }
    expect(out.routesYaml).not.toContain('healthCheck');
    for (const upstream of config.upstreams.filter((u) => u.id.endsWith('-orders'))) {
      expect(upstream.targets).toHaveLength(3);
      expect(upstream.loadBalancing).toBe('round-robin');
      expect(upstream.outlierEjection).toMatchObject({ consecutiveFailures: 3, ejectionMs: 5000 });
    }
    for (const upstream of config.upstreams.filter((u) => u.id.endsWith('-flaky'))) {
      expect(upstream.targets).toHaveLength(1);
      expect(upstream.circuitBreaker).toMatchObject({
        failureThreshold: 5,
        openDurationMs: 8000,
        halfOpenMaxRequests: 1,
        halfOpenSuccessThreshold: 1,
      });
    }
  });

  it('manifest ids equal the config ids exactly', () => {
    expect(config.routes.map((r) => r.id).sort()).toEqual(
      out.manifest.sets.flatMap((s) => s.routes).sort(),
    );
    expect(config.upstreams.map((u) => u.id).sort()).toEqual(
      out.manifest.sets.flatMap((s) => s.upstreams).sort(),
    );
    expect(clients.clients.map((c) => c.id).sort()).toEqual(
      out.manifest.sets.map((s) => s.client).sort(),
    );
    for (const set of out.manifest.sets) {
      for (const target of set.targets) {
        const upstream = config.upstreams.find((u) => u.id === target.upstream);
        expect(upstream?.targets.map((t) => t.id)).toContain(target.id);
      }
    }
  });

  it('applies the lane route settings', () => {
    const set = out.manifest.sets[0];
    if (set === undefined) throw new Error('no set');
    const byKind = (kind: string) => config.routes.find((r) => r.id === `${set.id}-${kind}`);
    expect(byKind('limit')?.rateLimit).toMatchObject({ capacity: 10, refillRatePerSecond: 2 });
    expect(byKind('cache')?.cache).toMatchObject({ enabled: true, ttlSeconds: 20 });
    expect(byKind('retry')?.retries.maxAttempts).toBe(3);
    // _failTimes is counted per mock replica, so the retry route needs a single-target upstream (deterministic retries).
    expect(byKind('retry')?.upstreamId).toBe(`${set.id}-flaky`);
    expect(byKind('route')?.auth.required).toBe(true);
    expect(byKind('breaker')?.upstreamId).toBe(`${set.id}-flaky`);
  });

  it('is deterministic: the same input gives identical bytes', () => {
    const again = generate({ sets, seed: 'test-seed' });
    expect(again.routesYaml).toBe(out.routesYaml);
    expect(again.clientsYaml).toBe(out.clientsYaml);
    expect(again.manifestJson).toBe(out.manifestJson);
    expect(again.keysJson).toBe(out.keysJson);
  });
});

describe('keys and shapes', () => {
  it('keeps plaintext keys out of the YAML and manifest, and out of the clients file', () => {
    const out = generate({ sets: 12, seed: 's' });
    for (const key of Object.values(out.keys)) {
      expect(key).toMatch(/^pg_[A-Za-z0-9_-]{43}$/);
      expect(out.routesYaml).not.toContain(key);
      expect(out.clientsYaml).not.toContain(key);
      expect(out.manifestJson).not.toContain(key);
    }
    expect(new Set(Object.values(out.keys)).size).toBe(12);
  });

  it('different seeds give different digests; no seed gives random keys', () => {
    expect(generate({ sets: 1, seed: 'a' }).clientsYaml).not.toBe(
      generate({ sets: 1, seed: 'b' }).clientsYaml,
    );
    expect(generate({ sets: 1 }).keysJson).not.toBe(generate({ sets: 1 }).keysJson);
  });

  it('maps set counts to lanes x generations and rejects other counts', () => {
    expect(shapeOf({ sets: 1 })).toEqual({ lanes: 1, generations: 1 });
    expect(shapeOf({ sets: 12 })).toEqual({ lanes: 12, generations: 1 });
    expect(shapeOf({ sets: 24 })).toEqual({ lanes: 12, generations: 2 });
    expect(shapeOf({ sets: 48 })).toEqual({ lanes: 12, generations: 4 });
    expect(() => shapeOf({ sets: 13 })).toThrow(/multiple of 12/);
    expect(() => shapeOf({ sets: 0 })).toThrow();
  });

  it('requires exactly three replicas', () => {
    expect(() => generate({ sets: 1, replicas: ['http://a:1'] })).toThrow(/3 replicas/);
  });
});
