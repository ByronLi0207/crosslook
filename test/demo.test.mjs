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
  const lines = plain.stdout.trimEnd().split('\n');
  assert.equal(lines.length, 5);
  assert.deepEqual(lines[1].split(','), [
    '2', '2', '0.5', '0.75', 'fixed', '2', '0', '2', '0.5', '0.5', '0.625', '0.625',
    '0.5625', '0.0625', '0.5625', '0.0625', 'interior', 'interior', 'interior', 'interior', 'true',
  ]);
  const withInput = run(...flags, '--pairs', input);
  assert.equal(withInput.status, 0, withInput.stderr);
  assert.equal(withInput.stdout, plain.stdout);
});

test('CLI replay CSV records reached looks, observed statistics and inclusive policy cutoffs', t => {
  const input = sampleFile(t, 'a,b\n1,1\n' + '1,0\n'.repeat(8) + '0,1\n');
  const result = run('--replay-csv', '--horizon', '10', '--stride', '2', '--alpha', '5e-2', '--alternative', '6e-1', '--pairs', input);
  assert.equal(result.status, 0, result.stderr);
  const [header, ...lines] = result.stdout.trimEnd().split('\n');
  assert.equal(header, 'horizon,stride,alpha,alternative,policy,discordances,look_reached,data_pair_index,a_wins,fixed_look_p_value,e_value,lower_a_wins,upper_a_wins,first_crossing');
  assert.equal(lines.length, 20);
  assert.ok(!result.stdout.includes('local-pairs.csv'));

  const rows = lines.map(line => line.split(','));
  const find = (policy, look) => rows.find(row => row[4] === policy && row[5] === look);
  const crossing = find('naive', '6');
  assert.deepEqual(crossing.slice(0, 10), ['10', '2', '0.05', '0.6', 'naive', '6', 'true', '7', '6', '0.03125']);
  assert.ok(Math.abs(Number(crossing[10]) - 64 / 7) < 1e-12);
  assert.deepEqual(crossing.slice(11), ['0', '6', 'true']);
  assert.deepEqual(find('naive', '8').slice(11), ['0', '8', 'false']);
  assert.deepEqual(find('fixed', '6').slice(11), ['', '', 'false']);
  assert.deepEqual(find('fixed', '10').slice(6), ['false', '', '', '', '', '1', '9', '']);
});

test('CLI replay CSV requires a source and accepts the explicit bundled example', () => {
  const missing = run('--replay-csv');
  assert.equal(missing.status, 1, missing.stdout);
  assert.equal(missing.stdout, '');
  assert.match(missing.stderr, /--replay-csv requires --pairs FILE or --example/);

  const result = run('--replay-csv', '--example', '--horizon', '6', '--stride', '3');
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /^6,3,0\.05,0\.6,naive,6,true,8,6,0\.03125,[^,]+,0,6,true$/m);
});

test('CLI replay CSV keeps the exact e-value at an inclusive anytime crossing', t => {
  const input = sampleFile(t, 'a,b\n' + '0,1\n'.repeat(7));
  const result = run('--replay-csv', '--horizon', '7', '--stride', '7', '--alpha', '0.0625', '--pairs', input);
  assert.equal(result.status, 0, result.stderr);
  const anytime = result.stdout.trimEnd().split('\n').at(-1).split(',');
  assert.deepEqual(anytime.slice(4), ['anytime', '7', 'true', '7', '0', '0.015625', '16', '0', '7', 'true']);
});

test('CLI requires a choice between the two CSV exports', () => {
  const result = run('--csv', '--replay-csv');
  assert.equal(result.status, 1);
  assert.equal(result.stdout, '');
  assert.match(result.stderr, /choose either --csv or --replay-csv/i);
});

test('the default terminal summary reports the design without a synthetic replay', () => {
  const result = run();
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /^Repeated peeking has a 22\.73% false-positive risk\. Testing once at the end has a 3\.52% risk\./);
  assert.match(result.stdout, /q is the A-win probability among discordances/i);
  assert.match(result.stdout, /rejection in either direction/i);
  assert.match(result.stdout, /--csv > design\.csv/);
  assert.doesNotMatch(result.stdout, /Synthetic replay|Discordant wins|First rejects/);
});

test('CLI replay reports the observed first crossing and an unreached final look', t => {
  const input = sampleFile(t, 'a,b\n1,1\n' + '1,0\n'.repeat(5));
  const result = run('--horizon', '6', '--alpha', '0.12', '--pairs', input);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /Final look only +Final look not reached/);
  assert.match(result.stdout, /Repeated peeking +First rejects in favor of A at discordance 5 \(data pair 6, 5 A wins and 0 B wins\)/);
  assert.match(result.stdout, /Choosing or changing the plan after seeing outcomes makes the replay exploratory/);
  assert.ok(!result.stdout.includes('local-pairs.csv'));
});

test('CLI replay numbers data pairs across blank lines and distinguishes A/B totals', t => {
  const input = sampleFile(t, 'a,b\n1,0\n\n1,0\n1,0\n \n1,0\n1,0\n1,0\n1,0\n0,1\n');
  const result = run('--horizon', '6', '--pairs', input);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /Repeated peeking +First rejects in favor of A at discordance 6 \(data pair 6, 6 A wins and 0 B wins\)/);
  assert.match(result.stdout, /Discordant wins in the file: 7 A, 1 B\. Discordant wins within the plan: 6 A, 0 B\./);
  assert.match(result.stdout, /--replay-csv > replay\.csv/);
});

test('CLI replay can report a crossing in favor of B and rejects two input sources', t => {
  const input = sampleFile(t, 'a,b\n' + '0,1\n'.repeat(6));
  const result = run('--horizon', '6', '--pairs', input);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /First rejects in favor of B at discordance 6 \(data pair 6, 0 A wins and 6 B wins\)/);

  const ambiguous = run('--example', '--pairs', input);
  assert.equal(ambiguous.status, 1, ambiguous.stdout);
  assert.equal(ambiguous.stdout, '');
  assert.match(ambiguous.stderr, /Choose either --pairs FILE or --example/);
});

test('synthetic replay prints all four policies with their own crossing or status', () => {
  const allCross = run('--example', '--horizon', '6', '--alpha', '0.4');
  assert.equal(allCross.status, 0, allCross.stderr);
  assert.match(allCross.stdout, /Final look only +First rejects in favor of A at discordance 6 \(data pair 8,/);
  assert.match(allCross.stdout, /Repeated peeking +First rejects in favor of A at discordance 3 \(data pair 4,/);
  assert.match(allCross.stdout, /Alpha spending +First rejects in favor of A at discordance 4 \(data pair 5,/);
  assert.match(allCross.stdout, /Anytime-valid +First rejects in favor of A at discordance 4 \(data pair 5,/);

  const threeCross = run('--example', '--horizon', '6', '--stride', '3');
  assert.equal(threeCross.status, 0, threeCross.stderr);
  for (const label of ['Final look only', 'Repeated peeking', 'Alpha spending']) {
    assert.match(threeCross.stdout, new RegExp(`${label} +First rejects in favor of A at discordance 6 \\(data pair 8,`));
  }
  assert.match(threeCross.stdout, /Anytime-valid +No rejection at observed looks/);
  assert.match(run('--example', '--horizon', '101').stdout, /Final look only +Final look not reached/);
});

test('synthetic replay at horizon six and alpha 0.20 reports each first rejection', () => {
  const result = run('--example', '--horizon', '6', '--alpha', '0.20');
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /Final look only +First rejects in favor of A at discordance 6 \(data pair 8,/);
  assert.match(result.stdout, /Repeated peeking +First rejects in favor of A at discordance 4 \(data pair 5,/);
  assert.match(result.stdout, /Alpha spending +First rejects in favor of A at discordance 4 \(data pair 5,/);
  assert.match(result.stdout, /Anytime-valid +First rejects in favor of A at discordance 5 \(data pair 6,/);
});

test('CLI keeps decimal alpha on both sides of an exact threshold', () => {
  const cutoffs = [
    ['5', '0.062499999999999999', '0.0625', '0.062500000000000001'],
    ['6', '0.031249999999999999', '0.03125', '0.031250000000000001'],
  ];
  for (const [horizon, below, equal, above] of cutoffs) {
    const flags = ['--horizon', horizon, '--stride', horizon];
    for (const [alpha, mass] of [[below, 0], [equal, Number(equal)], [above, Number(equal)]]) {
      const result = run('--csv', ...flags, '--alpha', alpha);
      assert.equal(result.status, 0, result.stderr);
      const fixed = result.stdout.split('\n')[1].split(',');
      assert.equal(fixed[2], alpha);
      assert.equal(Number(fixed[8]), mass, `horizon ${horizon}, alpha ${alpha}`);
    }
  }
  const precise = run('--horizon', '5', '--stride', '5', '--alpha', cutoffs[0][1]);
  assert.match(precise.stdout, /^Target 6\.2499999999999999%/m);
});

test('CLI rejects invalid decimals before conversion can round them onto a valid bound', () => {
  for (const [flag, value, message] of [
    ['horizon', '6.0000000000000001', /horizon.*whole number/i],
    ['horizon', '1000.00000000000001', /horizon.*whole number/i],
    ['stride', '2.9999999999999999', /stride.*whole number/i],
    ['alternative', '1.0000000000000000001', /alternative.*0.*1/i],
    ['alternative', '-1e-400', /alternative.*0.*1/i],
  ]) {
    const result = run('--csv', `--${flag}=${value}`);
    assert.equal(result.status, 1, `--${flag}=${value}`);
    assert.equal(result.stdout, '');
    assert.match(result.stderr, message);
  }

  const exact = run('--csv', '--horizon', '1e1', '--stride', '5.0', '--alternative', '+1.00');
  assert.equal(exact.status, 0, exact.stderr);
  assert.match(exact.stdout, /^10,5,0\.05,1,fixed,/m);
});

test('CLI distinguishes tiny positive probabilities from zero', () => {
  const flags = ['--horizon', '17', '--stride', '17', '--alpha', '0.00002', '--alternative', '0.5'];
  const result = run(...flags);
  assert.equal(result.status, 0, result.stderr);
  for (const policy of ['Final look only', 'Repeated peeking', 'Alpha spending']) {
    assert.match(result.stdout, new RegExp(`^${policy} +<0\\.01% +<0\\.01%$`, 'm'));
  }
  assert.match(result.stdout, /^Anytime-valid +0\.00% +0\.00%$/m);
  const csv = run('--csv', ...flags);
  assert.equal(csv.status, 0, csv.stderr);
  const fixed = csv.stdout.split('\n')[1].split(',');
  assert.equal(Number(fixed[9]), 2 ** -16);
});

test('CLI displays power that rounds to one as near certainty while preserving numeric CSV', () => {
  const flags = ['--horizon', '1000', '--stride', '1', '--alternative', '0.8'];
  const result = run(...flags);
  assert.equal(result.status, 0, result.stderr);
  for (const policy of ['Final look only', 'Repeated peeking', 'Alpha spending', 'Anytime-valid']) {
    assert.match(result.stdout, new RegExp(`^${policy} +[0-9.]+% +>99\\.99%$`, 'm'));
  }
  const csv = run('--csv', ...flags);
  assert.equal(csv.status, 0, csv.stderr);
  const [header, ...lines] = csv.stdout.trimEnd().split('\n');
  const column = header.split(',');
  const finalRows = lines.map(line => line.split(',')).filter(fields => fields[5] === '1000');
  assert.equal(finalRows.length, 4);
  for (const row of finalRows) {
    assert.equal(row[column.indexOf('alt_cumulative')], '1');
    assert.equal(row[column.indexOf('alt_endpoint')], 'interior');
  }
  const certain = run('--horizon', '9', '--alternative', '1');
  assert.equal(certain.status, 0, certain.stderr);
  assert.match(certain.stdout, /^Final look only +[0-9.]+% +100\.00%$/m);
});

test('CLI preserves the precise alternative in labels and CSV and warns on rounding', () => {
  const exact = '0.999999999999999999';
  const options = ['--horizon', '9', '--alternative', exact];
  const summary = run(...options);
  assert.equal(summary.status, 0, summary.stderr);
  assert.ok(summary.stdout.includes(`Power at q=${exact}\n`));
  assert.match(summary.stderr, /a win probability rounds to an endpoint/);
  assert.match(summary.stderr, /--details/);
  assert.doesNotMatch(summary.stderr, /binary64/);

  const csv = run('--csv', '--details', ...options);
  assert.equal(csv.status, 0, csv.stderr);
  assert.match(csv.stderr, /A-win weight rounds to 1 in binary64/);
  const row = csv.stdout.trimEnd().split('\n').slice(1).map(line => line.split(','))
    .find(fields => fields[4] === 'naive' && fields[5] === '9');
  assert.equal(row[3], exact);
  assert.ok(Number(row[10]) > 0);
});

test('CLI distinguishes true underflow from rounding while keeping exact alternatives', () => {
  const tiny = '0.' + '0'.repeat(399) + '1';
  const result = run('--csv', '--details', '--horizon', '6', '--alternative', '1e-400');
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stderr, /A-win weight underflows to 0 in binary64/);
  assert.equal(result.stdout.split('\n')[1].split(',')[3], tiny);
  const endpoint = run('--csv', '--horizon', '6', '--alternative', '0');
  assert.equal(endpoint.status, 0, endpoint.stderr);
  assert.equal(endpoint.stderr, '');
});

test('CLI distinguishes zero-look, partial, and complete replays', t => {
  const input = sampleFile(t, 'a,b\n1,0\n1,1\n0,1\n0,0\n');
  for (const [horizon, stride, scheduledLooks, fixedStatus, otherStatus] of [
    ['6', '5', 0, 'Final look not reached', 'No scheduled looks observed'],
    ['6', '2', 1, 'Final look not reached', 'No rejection yet'],
    ['2', '1', 2, 'No rejection at observed looks', 'No rejection at observed looks'],
  ]) {
    const result = run('--horizon', horizon, '--stride', stride, '--pairs', input);
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, new RegExp(`${scheduledLooks} scheduled looks? reached`));
    assert.match(result.stdout, new RegExp(`^Final look only +${fixedStatus}$`, 'm'));
    for (const policy of ['Repeated peeking', 'Alpha spending', 'Anytime-valid']) {
      assert.match(result.stdout, new RegExp(`^${policy} +${otherStatus}$`, 'm'));
    }
  }
});

test('CLI rejects invalid settings and malformed or oversized input before emitting CSV', t => {
  const input = sampleFile(t, 'a,b\n1,2\n');
  for (const [args, message] of [
    [['--stride', '0'], /stride/i],
    [['--horizon', '0x10'], /horizon/i],
    [['--alpha', '5'], /alpha/i],
    [['--alternative', 'NaN'], /alternative/i],
    [['--unknown'], /unknown/i],
    [['--pairs', input], /Line 2, column 2 \(b\).*expected 0 or 1/i],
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
