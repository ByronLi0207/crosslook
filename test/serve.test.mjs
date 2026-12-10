import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:net';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const preview = fileURLToPath(new URL('../scripts/serve.mjs', import.meta.url));

function startPreview(port) {
  return spawn(process.execPath, [preview], {
    env: { ...process.env, PORT: String(port) },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
}

test('an occupied preview port gives a short recovery instruction', async t => {
  const occupied = createServer();
  occupied.listen(0, '127.0.0.1');
  await once(occupied, 'listening');
  t.after(() => new Promise(resolve => occupied.close(resolve)));

  const port = occupied.address().port;
  const child = startPreview(port);
  let stderr = '';
  child.stderr.setEncoding('utf8');
  child.stderr.on('data', chunk => { stderr += chunk; });
  const [status] = await once(child, 'close');

  assert.equal(status, 1);
  assert.match(stderr, new RegExp(`Port ${port} is already in use`));
  assert.match(stderr, /PORT=0 npm start/);
  assert.doesNotMatch(stderr, /\n\s+at\s/);
});

test('an automatic preview port serves both bundled CSVs at the Pages path', { timeout: 5000 }, async t => {
  const child = startPreview(0);
  const closed = once(child, 'close');
  t.after(async () => {
    child.kill();
    await closed;
  });

  const [chunk] = await once(child.stdout, 'data');
  const address = /http:\/\/127\.0\.0\.1:\d+\//.exec(String(chunk))?.[0];
  assert.ok(address);
  for (const file of ['example-pairs.csv', 'replay-pairs.csv']) {
    const example = await fetch(new URL(`crosslook/${file}`, address));
    assert.equal(example.status, 200);
    assert.match(example.headers.get('content-type'), /^text\/csv/);
    assert.equal(await example.text(), readFileSync(new URL(`../docs/${file}`, import.meta.url), 'utf8'));
  }

  await t.test('the guide leads to method sections on the assigned preview port', async () => {
    const guide = readFileSync(new URL('../docs/guide.md', import.meta.url), 'utf8');
    for (const [, href] of guide.matchAll(/\]\((https?:\/\/(?:127\.0\.0\.1|localhost)(?:[:/][^)]*)?)\)/g)) {
      assert.equal(new URL(href).origin, new URL(address).origin, `Guide link points to another preview: ${href}`);
    }

    const home = await fetch(new URL('crosslook/', address));
    const methodLink = /href="([^"]+)"[^>]*>Calculation details<\/a>/.exec(await home.text())?.[1];
    assert.ok(methodLink, 'The preview links to Calculation details');
    const method = await fetch(new URL(methodLink, home.url));
    assert.equal(method.status, 200);
    assert.equal(new URL(method.url).origin, new URL(address).origin);
    const html = await method.text();
    for (const id of ['planning', 'rules', 'audit-csv']) {
      assert.match(html, new RegExp(`<h2 id="${id}">`));
    }
  });
});
