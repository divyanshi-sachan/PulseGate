import { parseClients, parseConfigText } from '@pulsegate/config';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import { hashApiKey } from '../../../gateway/src/auth/api-key.ts';
import {
  clientsYaml,
  DEFAULTS,
  newSecrets,
  problems,
  routesYaml,
  runCommand,
  testCommand,
  type Answers,
} from './model.ts';

const flags = [
  'stripPrefix',
  'writes',
  'auth',
  'retry',
  'dashboard',
  'browser',
  'forwardAuth',
] as const;
const combinations: Answers[] = Array.from({ length: 2 ** flags.length * 2 }, (_, n) => ({
  ...DEFAULTS,
  ...Object.fromEntries(flags.map((flag, bit) => [flag, ((n >> bit) & 1) === 1])),
  cacheSeconds: n >= 2 ** flags.length ? 30 : 0,
}));

describe('setup guide output', () => {
  it('is accepted by the real configuration schema for every combination', async () => {
    const { apiKeySha256 } = await newSecrets();
    for (const answers of combinations) {
      expect(problems(answers)).toEqual({});
      const config = parseConfigText(routesYaml(answers), 'yaml');
      expect(config.routes).toHaveLength(1 + Number(answers.writes) + Number(answers.browser));
      expect(() => parseClients(parse(clientsYaml(answers, apiKeySha256)))).not.toThrow();
    }
  });

  it('makes keys the gateway recognises and never puts the key in a file', async () => {
    const secrets = await newSecrets();
    expect(secrets.apiKey).toMatch(/^pg_[A-Za-z0-9_-]{43}$/);
    expect(secrets.apiKeySha256).toBe(hashApiKey(secrets.apiKey));
    expect(clientsYaml(DEFAULTS, secrets.apiKeySha256)).not.toContain(secrets.apiKey);
    expect(testCommand(DEFAULTS, secrets.apiKey)).toContain(secrets.apiKey);
  });

  it('lets preflights through without a key and keeps credentials off them', () => {
    const yaml = routesYaml({ ...DEFAULTS, browser: true, forwardAuth: true });
    const config = parseConfigText(yaml, 'yaml');
    const preflight = config.routes.find((route) => route.id === 'preflight');
    expect(preflight?.methods).toEqual(['OPTIONS']);
    expect(preflight?.auth.required).toBe(false);
    expect(preflight?.forwarding.authorization).toBe(false);
    expect(config.routes.find((route) => route.id === 'read')?.methods).toContain('HEAD');
    expect(config.routes.find((route) => route.id === 'read')?.forwarding.authorization).toBe(true);
  });

  it('tests a real path when given one', () => {
    expect(testCommand({ ...DEFAULTS, testPath: '/api/books' }, 'k')).toContain('8080/api/books');
    expect(problems({ ...DEFAULTS, testPath: 'books' }).testPath).toBeDefined();
  });

  it('publishes the admin port on loopback only', () => {
    const command = runCommand({ ...DEFAULTS, dashboard: true }, 't');
    expect(command).toContain('-p 127.0.0.1:9090:9090');
    expect(runCommand(DEFAULTS, 't')).not.toContain('9090');
  });

  it('rejects addresses the gateway would reject', () => {
    for (const upstreamUrl of ['ftp://x', 'nope', 'http://u:p@x', 'http://x?a=1']) {
      expect(problems({ ...DEFAULTS, upstreamUrl }).upstreamUrl).toBeDefined();
    }
    for (const pathPrefix of ['api', '/a/', '/a/../b', '/a b']) {
      expect(problems({ ...DEFAULTS, pathPrefix }).pathPrefix).toBeDefined();
    }
  });
});
