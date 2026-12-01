import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';

const port = Number(process.env.PORT ?? 4173);
if (!Number.isInteger(port) || port < 0 || port > 65535) {
  throw new RangeError('PORT must be a whole number from 0 to 65535.');
}

const assets = new Map([
  ['index.html', 'text/html; charset=utf-8'],
  ['styles.css', 'text/css; charset=utf-8'],
  ['app.mjs', 'text/javascript; charset=utf-8'],
  ['analysis-state.mjs', 'text/javascript; charset=utf-8'],
  ['chart.mjs', 'text/javascript; charset=utf-8'],
  ['audit-worker.mjs', 'text/javascript; charset=utf-8'],
  ['engine.mjs', 'text/javascript; charset=utf-8'],
  ['method.html', 'text/html; charset=utf-8'],
  ['example-pairs.csv', 'text/csv; charset=utf-8'],
  ['replay-pairs.csv', 'text/csv; charset=utf-8'],
]);

function reply(response, status, body, contentType = 'text/plain; charset=utf-8') {
  response.writeHead(status, { 'Content-Type': contentType, 'X-Content-Type-Options': 'nosniff' });
  response.end(body);
}

const server = createServer(async (request, response) => {
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    response.setHeader('Allow', 'GET, HEAD');
    reply(response, 405, 'Method not allowed');
    return;
  }

  const path = request.url.split('?')[0];
  if (path === '/crosslook') {
    response.writeHead(308, { Location: '/crosslook/' }).end();
    return;
  }
  // Serve the same files at a Pages-style project subpath for local testing.
  const base = path.startsWith('/crosslook/') ? '/crosslook/' : '/';
  const name = path.startsWith(base) ? path.slice(base.length) || 'index.html' : '';
  const contentType = assets.get(name);
  if (!contentType) {
    reply(response, 404, 'Not found');
    return;
  }

  try {
    const data = await readFile(new URL(`../docs/${name}`, import.meta.url));
    reply(response, 200, request.method === 'HEAD' ? undefined : data, contentType);
  } catch {
    reply(response, 500, 'Could not read a site asset.');
  }
});

server.on('error', error => {
  const message = error.code === 'EADDRINUSE'
    ? `Port ${port} is already in use. Run PORT=0 npm start to choose an available port.`
    : `Cannot start the preview (${error.code ?? 'unknown error'}).`;
  console.error(message);
  process.exitCode = 1;
});

server.listen(port, '127.0.0.1', () => {
  console.log(`Crosslook is available at http://127.0.0.1:${server.address().port}/`);
});
