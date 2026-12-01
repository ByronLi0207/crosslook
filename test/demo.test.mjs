import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, truncateSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const script = fileURLToPath(new URL('../scripts/demo.mjs', import.meta.url));
const run = (...args) => spawnSync(process.execPath, [script, ...args], { encoding: 'utf8' });

function sampleFile(t, data) {
  const directory = mkdtempSync(join(tmpdir(), 'crosslook-demo-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const file = join(directory, 'local-pairs.csv');
  writeFileSync(file, data);
  return file;
}

test('CLI flags apply to every row and a local replay does not change the exported design', t => {
  const input = sampleFile(t, 'a,b\n1,1\n1,0\n');
  const flags = ['--csv', '--horizon', '2', '--stride', '2', '--alpha', '0.5', '--alternative', '0.75'];
  const plain = run(...flags);
  assert.equal(plain.status, 0, plain.stderr);
  assert.equal(plain.stdout.trim().split('\n').length, 5);
  assert.match(plain.stdout, /^2,2,0\.5,0\.75,fixed,2,0,2,0\.5,0\.5,0\.625,0\.625$/m);
  const withInput = run(...flags, '--pairs', input);
  assert.equal(withInput.status, 0, withInput.stderr);
  assert.equal(withInput.stdout, plain.stdout);
});

test('CLI replay reports the observed first crossing and an unreached final look', t => {
  const input = sampleFile(t, 'a,b\n1,1\n' + '1,0\n'.repeat(5));
  const result = run('--horizon', '6', '--alpha', '0.12', '--pairs', input);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /Final only +Final look not reached/);
  assert.match(result.stdout, /Repeated +First rejects at discordance 5 \(pair 6\)/);
  assert.ok(!result.stdout.includes('local-pairs.csv'));
});

test('CLI rejects invalid settings and malformed or oversized input before emitting CSV', t => {
  const input = sampleFile(t, 'a,b\n1,2\n');
  for (const [args, message] of [
    [['--stride', '0'], /stride/i],
    [['--horizon', '0x10'], /horizon/i],
    [['--alpha', '5'], /alpha/i],
    [['--alternative', 'NaN'], /alternative/i],
    [['--unknown'], /unknown/i],
    [['--pairs', input], /Line 2/i],
  ]) {
    const result = run('--csv', ...args);
    assert.notEqual(result.status, 0);
    assert.equal(result.stdout, '');
    assert.match(result.stderr, message);
  }
  truncateSync(input, 4 * 1024 * 1024 + 1);
  const oversized = run('--csv', '--pairs', input);
  assert.notEqual(oversized.status, 0);
  assert.equal(oversized.stdout, '');
  assert.match(oversized.stderr, /4 MiB/);
});
