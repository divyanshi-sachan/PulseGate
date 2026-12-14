import { createHash, randomBytes } from 'node:crypto';
import { mkdir, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import {
  assertClientsForAuth,
  ConfigError,
  loadClientsFile,
  loadConfigFile,
} from '@pulsegate/config';
import { AdminClientError, createAdminClient } from './admin-client.ts';
import { explainError, routeSnippet } from './helpers.ts';

export interface CliIo {
  out: (line: string) => void;
  err: (line: string) => void;
  env: Record<string, string | undefined>;
}

const USAGE = `Usage: pulsegate <command>
  validate <config> [--clients <file>]   check a configuration file offline
  init [--dir <dir>] [--upstream <url>]  write a starter routes.yaml and clients.yaml
  keygen --client <id>                   create an API key (shown once) and its digest
  status [--url <admin url>]             gateway and upstream health
  routes [--url <admin url>]             configured routes
  explain <ERROR_CODE>                   what a gateway error code means
The admin token is read from PULSEGATE_ADMIN_TOKEN, never from an argument.`;

/** Same format as the gateway (ADR-0031); a test keeps them equal. */
function newKey(): { key: string; sha256: string } {
  const key = `pg_${randomBytes(32).toString('base64url')}`;
  return { key, sha256: createHash('sha256').update(key, 'utf8').digest('hex') };
}

const clientsYaml = (client: string, sha256: string) =>
  `clients:\n  - id: ${JSON.stringify(client)}\n    keys:\n      - id: k1\n        sha256: '${sha256}'\n`;

const CLIENT_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;

export async function run(argv: readonly string[], io: CliIo): Promise<number> {
  try {
    return await dispatch(argv, io);
  } catch (error) {
    if (error instanceof ConfigError || error instanceof AdminClientError) {
      io.err(error.message);
      return 1;
    }
    io.err(error instanceof Error ? error.message : String(error));
    return 1;
  }
}

async function requireFile(path: string): Promise<void> {
  try {
    if ((await stat(path)).isFile()) return;
  } catch {
    // falls through to the same message
  }
  throw new AdminClientError(`file not found: ${path}`);
}

async function dispatch(argv: readonly string[], io: CliIo): Promise<number> {
  const [command, ...rest] = argv;
  if (command === '--help' || command === '-h' || command === 'help') {
    io.out(USAGE);
    return 0;
  }
  const { values, positionals } = parseArgs({
    args: rest,
    allowPositionals: true,
    options: {
      clients: { type: 'string' },
      client: { type: 'string' },
      dir: { type: 'string' },
      upstream: { type: 'string' },
      url: { type: 'string' },
    },
  });
  const admin = () => {
    const token = io.env['PULSEGATE_ADMIN_TOKEN'];
    if (token === undefined || token === '') {
      throw new AdminClientError('set PULSEGATE_ADMIN_TOKEN to the gateway admin token');
    }
    const url = values.url ?? io.env['PULSEGATE_ADMIN_URL'] ?? 'http://127.0.0.1:9090';
    return createAdminClient({ url, token });
  };

  switch (command) {
    case 'validate': {
      const [path] = positionals;
      if (path === undefined) break;
      await requireFile(path);
      const config = await loadConfigFile(path);
      if (values.clients !== undefined) {
        assertClientsForAuth(config, await loadClientsFile(values.clients), values.clients);
      }
      io.out(
        `OK: ${String(config.routes.length)} routes, ${String(config.upstreams.length)} upstreams`,
      );
      return 0;
    }
    case 'keygen': {
      if (values.client === undefined || !CLIENT_ID.test(values.client)) break;
      const { key, sha256 } = newKey();
      io.out(`API key (shown once): ${key}`);
      io.out(clientsYaml(values.client, sha256));
      return 0;
    }
    case 'init': {
      const dir = values.dir ?? '.';
      const routes = routeSnippet({
        id: 'example',
        pathPrefix: '/api/example',
        upstreamUrl: values.upstream ?? 'http://127.0.0.1:4001',
      });
      const { key, sha256 } = newKey();
      await mkdir(dir, { recursive: true });
      // 'wx': never overwrite a file that exists.
      await writeFile(join(dir, 'routes.yaml'), routes, { flag: 'wx' });
      await writeFile(join(dir, 'clients.yaml'), clientsYaml('example-client', sha256), {
        flag: 'wx',
      });
      io.out(`Wrote ${join(dir, 'routes.yaml')} and ${join(dir, 'clients.yaml')}`);
      io.out(`API key (shown once): ${key}`);
      return 0;
    }
    case 'status': {
      const client = admin();
      const [system, upstreams] = await Promise.all([client.system(), client.upstreams()]);
      io.out(
        `gateway ${system.version} ${system.ready ? 'ready' : 'not ready'}, rate limiting ${system.rateLimit.mode}${system.rateLimit.healthy ? '' : ' (backend unavailable)'}`,
      );
      for (const upstream of upstreams.upstreams) {
        const healthy = upstream.targets.filter((t) => t.state === 'healthy').length;
        io.out(
          `${upstream.id}: breaker ${upstream.breaker.state}, ${String(healthy)}/${String(upstream.targets.length)} targets healthy`,
        );
      }
      return 0;
    }
    case 'routes': {
      for (const route of (await admin().routes()).routes) {
        io.out(
          `${route.id}  ${route.methods.join(',')}  ${route.pathPrefix} -> ${route.upstreamId}`,
        );
      }
      return 0;
    }
    case 'explain': {
      const found = explainError((positionals[0] ?? '').toUpperCase());
      if (found === undefined) {
        io.err('unknown error code');
        return 1;
      }
      io.out(`${found.code} (HTTP ${String(found.status)}): ${found.message}\n${found.cause}`);
      return 0;
    }
  }
  io.err(USAGE);
  return 2;
}
