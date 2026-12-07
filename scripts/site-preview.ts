/** Serves the built website locally (`pnpm site:preview`): the same file allowlist and headers the playground uses. */
import { createServer } from 'node:http';
import { join } from 'node:path';
import { loadStaticFiles } from '../apps/playground-api/src/static-files.ts';

const files = loadStaticFiles(join(import.meta.dirname, '../apps/site/dist'));
const port = Number(process.env['PORT'] ?? '4200');

createServer((request, response) => {
  const file = files.get((request.url ?? '/').split('?')[0] ?? '/');
  if (file === undefined) {
    response.writeHead(404, { 'content-type': 'text/plain' }).end('Not found');
    return;
  }
  response.writeHead(200, file.headers).end(file.body);
}).listen(port, '127.0.0.1', () => {
  console.log(`site on http://localhost:${String(port)}`);
});
