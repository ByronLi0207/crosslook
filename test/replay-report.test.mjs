import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const script = fileURLToPath(new URL('../scripts/demo.mjs', import.meta.url));
const version = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version;
const run = (...args) => spawnSync(process.execPath, [script, ...args], { encoding: 'utf8' });

function batch(t, data) {
  const directory = mkdtempSync(join(tmpdir(), 'crosslook-report-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const input = join(directory, 'pairs.csv');
  writeFileSync(input, data);
  return { directory, input, args: ['--pairs', input, '--horizon', '12', '--stride', '4', '--alpha', '0.05'] };
}

const names = ['--a-name', 'Vision v2.8', '--b-name', 'Vision v2.7'];
const endOfBatch = 'P-013,0,1\nP-014,1,1\nP-015,0,0\n';
const prefix = '\uFEFF  " Case ID " , A , b\r\n\r\nP-001,1,1\r\nP-002,0,0\r\nP-003,1,1\r\nP-004,1,1\r\n'
  + Array.from({ length: 7 }, (_, i) => `P-00${i + 5},1,0\r\n`).join('')
  + '"BRK-012, ""north"" | 0007",1,0\r\n';

test('paired reports accept evaluator headers or explicit mappings and common binary outcomes', t => {
  const rows = [
    'FALSE,001,TRUE', ' No ,002, YeS ', '"fAiL",003,"PaSs"', '0,004,1',
    'no,005,pass', 'false,006,yes', 'fail,007,true', 'FALSE,008,TRUE',
  ];
  const { directory, input, args } = batch(t, ['v2_correct,sample_id,v1_correct', ...rows, ''].join('\r\n'));
  for (const [filename, flags, expected] of [
    ['aliases.md', [], 'A = "v1_correct", B = "v2_correct", case ID = "sample_id"'],
    ['mapped.md', ['--a-column', 'First result', '--b-column=Second result', '--id-column', 'Run Key'],
      'A = "First result", B = "Second result", case ID = "Run Key"'],
  ]) {
    if (flags.length) writeFileSync(input, ['Second result,Run Key,First result', ...rows, ''].join('\r\n'));
    const output = join(directory, filename);
    const result = run(...args, ...names, '--rule', 'spending', '--report', output, ...flags);
    assert.equal(result.status, 0, result.stderr);
    const report = readFileSync(output, 'utf8');
    assert.ok(report.includes(`| Input columns | ${expected.replaceAll('_', '\\_')} |`));
    assert.ok(report.includes('| First crossing | 8 | 008 | 8 | 8 (100.00%) | 0 (0.00%) | 100.00 |'));
  }
  for (const [flags, message] of [
    [['--example', '--a-column', 'First result'], /--a-column requires --pairs FILE/],
    [[...args, '--a-column', 'Missing header'], /cannot find.*"Missing header"/i],
    [[...args, '--a-column', 'First result', '--b-column', 'First result'], /distinct columns/i],
  ]) {
    const result = run(...flags);
    assert.equal(result.status, 1, result.stdout);
    assert.match(result.stderr, message);
  }
});

test('Markdown report gives the stopping snapshot and the full batch separately', t => {
  const { directory, args } = batch(t, prefix + endOfBatch);
  const output = join(directory, 'handoff.md');
  const result = run(...args, ...names, '--rule', 'spending', '--report', output,
    '--score-definition', 'Correct call at 80 µm', '--alternative', '0.8');
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(result.stdout.replaceAll('\\', '/').trimEnd().split(/\r?\n/), [
    'Alpha spending: First crossing favors A at data pair 12.',
    `Wrote report to ${output.replaceAll('\\', '/')}`,
  ]);
  const report = readFileSync(output, 'utf8');
  assert.ok(report.startsWith('# Paired replay report\n\nFirst crossing favors A at data pair 12.\n'));
  assert.ok(report.includes(`| Crosslook version | ${version} |`));
  assert.ok(report.includes('| Input file | pairs.csv |'));
  assert.ok(report.includes('| Score of 1 | Correct call at 80 µm |'));
  assert.ok(report.includes('| A version | Vision v2.8 |'));
  assert.ok(report.includes('| B version | Vision v2.7 |'));
  assert.ok(report.includes('| Planned checks | Every 4 disagreements through 12, including the final check |'));
  assert.ok(report.includes('| Checks observed in full file | 2 of 3 |'));
  assert.ok(report.includes('| False-positive target (%) | 5 |'));
  assert.ok(!report.includes('Alternative A win rate'));
  assert.ok(report.includes('| First crossing | 12 | BRK-012, "north" \\| 0007 | 8 | 11 (91.67%) | 3 (25.00%) | 66.67 |'));
  // At look 4, even two unanimous tails cost 2/16, above 0.05*4/12.
  // At look 8 the unanimous tails cost 2/256 and including 7-1 costs 18/256.
  assert.ok(report.includes('A wins at most 0 or at least 8 of the 8 disagreements.'));
  assert.ok(report.includes('The first crossing was at check 2 of 3 planned.'));
  // Counting the three trailing outcomes adds one correct A and two correct B calls.
  assert.ok(report.includes('| Full file | 15 |  | 9 | 12 (80.00%) | 5 (33.33%) | 46.67 |'));
  assert.ok(!report.includes(directory));
});

test('CSV report keeps explicit units, an unchanged quoted case ID, and version names next to results', t => {
  const { directory, args } = batch(t, prefix + endOfBatch);
  const output = join(directory, 'handoff.csv');
  const result = run(...args, ...names, '--rule', 'spending', '--report', output,
    '--score-definition', 'Correct call at 80 µm', '--alternative', '0.8');
  assert.equal(result.status, 0, result.stderr);
  const csv = readFileSync(output, 'utf8');
  assert.equal(csv.charCodeAt(0), 0xFEFF);
  const [header, first, full, end] = csv.slice(1).split('\r\n');
  assert.equal(header, 'Summary,Parts or cases,Case ID at crossing,Disagreements,A successes,A success rate (%),B successes,B success rate (%),A minus B (percentage points),A version,B version,Conclusion,Crosslook version,Input file,Rule,Score of 1,False-positive target (%),Check every (disagreements),Final check (disagreements),Scheduled checks reached,Scheduled checks planned,A wins at crossing,Lower crossing cutoff (A wins),Upper crossing cutoff (A wins)');
  assert.equal(first, ['First crossing,12,"BRK-012, ""north"" | 0007",8,11,91.67,3,25.00,66.67',
    ...Array(12).fill(''), '8,0,8'].join(','));
  assert.equal(full, `Full file,15,,9,12,80.00,5,33.33,46.67,Vision v2.8,Vision v2.7,First crossing favors A at data pair 12.,${version},pairs.csv,Alpha spending,Correct call at 80 µm,5,4,12,2,3,,,`);
  assert.equal(end, '');
});

test('report follows the rule selected in advance and can report an unreached final look', t => {
  const { directory, args } = batch(t, prefix + endOfBatch);
  const output = join(directory, 'final.md');
  const result = run(...args, ...names, '--rule', 'fixed', '--report', output);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /^Final look only: Final look not reached\./);
  const report = readFileSync(output, 'utf8');
  assert.ok(!report.includes('| First crossing |'));
  assert.ok(report.includes('| Full file | 15 | 9 |'));
  assert.ok(!report.includes('| Summary | Cases | Case ID |'));
  assert.ok(report.includes('| Score of 1 | Success as coded in the input |'));
});

test('report can show a B-favoring crossing with an unavailable case ID', t => {
  const { directory, args } = batch(t, 'a,b\n' + '0,1\n'.repeat(8));
  const output = join(directory, 'b-crossing.md');
  const result = run(...args, ...names, '--rule', 'spending', '--report', output);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /^Alpha spending: First crossing favors B at data pair 8\./);
  const report = readFileSync(output, 'utf8');
  assert.match(report, /\| First crossing \| 8 \| 8 \| 0 \(0\.00%\) \| 8 \(100\.00%\) \| -100\.00 \|/);
  assert.match(report, /The input has no case IDs\./);
});

test('CSV report drops unused crossing fields and keeps an explicit duplicate ID opt-in', t => {
  const { directory, args } = batch(t, prefix + endOfBatch);
  const output = join(directory, 'final.csv');
  const result = run(...args, ...names, '--rule', 'fixed', '--report', output, '--allow-duplicate-case-ids');
  assert.equal(result.status, 0, result.stderr);
  const [header, full] = readFileSync(output, 'utf8').slice(1).trimEnd().split('\r\n');
  const columns = header.split(',');
  assert.equal(columns.length, 21);
  assert.ok(!columns.includes('Case ID at crossing'));
  assert.ok(!columns.includes('A wins at crossing'));
  assert.ok(!columns.some(column => column.includes('crossing cutoff')));
  assert.equal(columns.at(-1), 'Repeated case IDs allowed');
  assert.match(full, /^Full file,15,9,/);
  assert.match(full, /,true$/);
});

test('report options require an explicit rule, names, file source and supported destination', t => {
  const { directory, input, args } = batch(t, 'a,b\n1,0\n');
  const output = join(directory, 'handoff.md');
  const reportFlags = ['--rule', 'anytime', '--report', output];
  const requiredNames = /--report requires both --a-name and --b-name/;
  for (const [flags, message] of [
    [[...args, ...names, '--report', output], /--rule must be one of/],
    [[...args, ...reportFlags], requiredNames],
    [[...args, ...reportFlags, ...names.slice(0, 2)], requiredNames],
    [[...args, ...reportFlags, ...names.slice(2)], requiredNames],
    [[...args, ...names, '--rule', 'spending'], /requires --report/],
    [[...names, '--rule', 'spending', '--report', output, '--example'], /--report requires --pairs/],
    [[...args, ...names, '--rule', 'spending', '--report', output, '--replay-csv'], /Choose one of --csv, --replay-csv, or --report/],
    [[...args, ...names, '--rule', 'spending', '--report', 'handoff.html'], /--report needs a \.md or \.csv file name/],
    [[...args, ...names, '--rule', 'spending', '--report', input], /already exists/],
  ]) {
    const result = run(...flags);
    assert.equal(result.status, 1, result.stdout);
    assert.equal(result.stdout, '');
    assert.match(result.stderr, message);
  }
  assert.deepEqual(readdirSync(directory), ['pairs.csv']);
  assert.equal(readFileSync(input, 'utf8'), 'a,b\n1,0\n');
});

test('report help lists both required system names', () => {
  const result = run('--help');
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /--report <file>[^\n]*\n\s+Requires --pairs, --rule, --a-name, and --b-name\./);
});
