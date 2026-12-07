#!/usr/bin/env node
import { createInterface } from 'node:readline';
import { createAdminClient } from '@pulsegate/cli';
import { createServer } from './server.ts';

const token = process.env['PULSEGATE_ADMIN_TOKEN'];
const url = process.env['PULSEGATE_ADMIN_URL'] ?? 'http://127.0.0.1:9090';
const handle = createServer({
  admin: token === undefined || token === '' ? undefined : createAdminClient({ url, token }),
});

for await (const line of createInterface({ input: process.stdin })) {
  if (line.trim() === '') continue;
  const answer = await handle(line);
  if (answer !== undefined) process.stdout.write(`${answer}\n`);
}
