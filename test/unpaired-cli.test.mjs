import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const script = fileURLToPath(new URL('../scripts/demo.mjs', import.meta.url));
const cwd = fileURLToPath(new URL('../examples/', import.meta.url));
const run = (...args) => spawnSync(process.execPath, [script, 'unpaired', ...args], { cwd, encoding: 'utf8' });

test('the unpaired subcommand reports both Monte Carlo estimates for each rule', () => {
  const args = ['checkout-traffic.csv', '--baseline', '0.08', '--variant', '0.10', '--seed', '42'];
  const result = run(...args);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stderr, '');
  assert.match(result.stdout, /^Simulated unpaired A\/B: 20,000 trials per scenario, seed 42\.$/m);
  assert.match(result.stdout, /^4 looks through 3,700 A and 3,100 B observations\.$/m);
  assert.match(result.stdout, /Null A=B=8\.00%; alternative A=8\.00%, B=10\.00%\./);
  assert.match(result.stdout, /False positive.*Power.*95% Monte Carlo intervals/);
  for (const rule of ['Final look only', 'Repeated peeking', 'Bonferroni split over looks', 'Anytime-valid']) {
    assert.match(result.stdout, new RegExp(`^${rule} +[\\d.]+% \\[.*\\] +[\\d.]+% \\[.*\\]$`, 'm'));
  }
  assert.doesNotMatch(result.stdout, /^Alpha spending\s/m);
  assert.equal(run(...args).stdout, result.stdout);
});

test('the unpaired subcommand reports invalid options and files on stderr', () => {
  const flags = ['--baseline', '0.08', '--variant', '0.10'];
  for (const [args, message] of [
    [['checkout-traffic.csv', ...flags, '--seed', '0'], /--seed.*whole number/],
    [['checkout-traffic.csv', ...flags, '--trials', '0'], /--trials.*whole number/],
    [['checkout-traffic.csv', '--variant', '0.1'], /--baseline.*required/],
    [['checkout-traffic.csv', ...flags, '--alpha', '1.00000000001'], /--alpha.*between 0 and 1/],
    [['missing.csv', ...flags], /Cannot find the traffic CSV "missing\.csv"\. Check the file name or use its full path\./],
    [['../docs/example-pairs.csv', ...flags], /line 1, column \d+: missing required header a_total/i],
  ]) {
    const result = run(...args);
    assert.equal(result.status, 1, result.stdout);
    assert.equal(result.stdout, '');
    assert.match(result.stderr, message);
  }
});

test('the unpaired subcommand rejects a repeated valued option even if both values match', () => {
  const result = run('checkout-traffic.csv', '--baseline', '0.08', '--variant', '0.10', '--trials', '2', '--seed', '42', '--seed=42');
  assert.equal(result.status, 1, result.stdout);
  assert.equal(result.stdout, '');
  assert.match(result.stderr, /Option --seed appears more than once\. Remove the duplicate and provide one value\./);
});

test('the unpaired subcommand explains its input and flags in help', () => {
  const result = run('--help');
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /Usage: crosslook unpaired/);
  assert.match(result.stdout, /a_total,b_total/);
  assert.match(result.stdout, /--baseline/);
});
