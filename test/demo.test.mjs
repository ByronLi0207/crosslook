import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, truncateSync, writeFileSync } from 'node:fs';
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

test('CLI rejects a repeated --alpha before applying the plan', () => {
  const result = run('--example', '--horizon', '6', '--stride', '6', '--alpha', '0.05', '--alpha', '0.01');
  assert.equal(result.status, 1, result.stdout);
  assert.equal(result.stdout, '');
  assert.match(result.stderr, /Option --alpha appears more than once\. Remove the duplicate and provide one value\./);
});

test('CLI rejects a repeated --pairs before choosing an input file', t => {
  const input = sampleFile(t, 'a,b\n1,0\n');
  const result = run('--horizon', '6', '--stride', '6', '--pairs', `${input}.missing`, `--pairs=${input}`);
  assert.equal(result.status, 1, result.stdout);
  assert.equal(result.stdout, '');
  assert.match(result.stderr, /Option --pairs appears more than once\. Remove the duplicate and provide one value\./);
});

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

test('CLI exports every paired failure in file order for follow-up', t => {
  const input = sampleFile(t, 'Count Line,System Match,v1_correct,b,v2_correct\r\n'
    + '0006,TRUE,FALSE,1,0\r\n'
    + '0007,TRUE,FALSE,0,1\r\n'
    + '\r\n'
    + '"BIN, ""cold""",FALSE,TRUE,0,1\r\n'
    + '0009,FALSE,TRUE,1,0\r\n');
  const flags = ['--pairs', input, '--id-column', 'Count Line', '--a-column', 'System Match', '--failures-csv'];
  const result = run(...flags, '--horizon', '1');
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stderr, 'Input columns: A = "System Match", B = "b", case ID = "Count Line".\n');
  assert.equal(result.stdout, '\uFEFFdata_pair_index,a,b,case_id\r\n'
    + '2,1,0,0007\r\n3,0,0,"BIN, ""cold"""\r\n4,0,1,0009\r\n');

  const clean = sampleFile(t, 'a,b\nyes,pass\n');
  const cleanResult = run('--failures-csv', '--pairs', clean);
  assert.equal(cleanResult.status, 0, cleanResult.stderr);
  assert.equal(cleanResult.stdout, '\uFEFFdata_pair_index,a,b\r\n');

  for (const conflict of [['--csv'], ['--replay-csv'], ['--report', 'handoff.md']]) {
    const rejected = run(...flags, ...conflict);
    assert.equal(rejected.status, 1, rejected.stdout);
    assert.equal(rejected.stdout, '');
    assert.match(rejected.stderr, /Choose one of .*--failures-csv/);
  }
  const missing = run('--failures-csv', '--example');
  assert.equal(missing.status, 1, missing.stdout);
  assert.match(missing.stderr, /--failures-csv requires --pairs FILE/);
});

test('CLI exports the source shelfmark for every failed digitization pair', t => {
  const input = sampleFile(t, 'Capture ID,Shelfmark,a,b\n'
    + '0071,MAP-04 / folio 13,1,1\n0072,MAP-04 / folio 14,0,1\n'
    + '0073,MAP-07 / folio 3,0,0\n0074,MAP-07 / folio 4,1,0\n');
  const result = run('--pairs', input, '--id-column', 'Capture ID',
    '--failures-csv', '--context-column', 'Shelfmark');
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stderr, 'Input columns: A = "a", B = "b", case ID = "Capture ID", context = "Shelfmark".\n');
  assert.equal(result.stdout, '\uFEFFdata_pair_index,a,b,case_id,context\r\n'
    + '2,0,1,0072,MAP-04 / folio 14\r\n3,0,0,0073,MAP-07 / folio 3\r\n4,1,0,0074,MAP-07 / folio 4\r\n');
});

test('CLI exports full-file success rates by service lane', t => {
  const input = sampleFile(t, 'Shipment,Service Lane,Original On Time,Revised On Time\n'
    + '0001,Urban AM,true,true\n0002,Regional PM,false,true\n'
    + '0003,Urban AM,true,false\n0004,Regional PM,false,false\n0005,Regional PM,true,true\n');
  const result = run('--pairs', input, '--a-column', 'Original On Time', '--b-column', 'Revised On Time',
    '--id-column', 'Shipment', '--group-csv', 'Service Lane', '--horizon', '1');
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stderr, 'Input columns: A = "Original On Time", B = "Revised On Time", case ID = "Shipment", group = "Service Lane".\n');
  assert.equal(result.stdout, '\uFEFFgroup,pairs,a_successes,b_successes,a_success_pct,b_success_pct,discordant\r\n'
    + 'Urban AM,2,2,1,100.00,50.00,1\r\nRegional PM,3,1,2,33.33,66.67,1\r\n');
});

test('CLI replays native Passed and Failed test outcomes', t => {
  const input = sampleFile(t, 'Test Case ID,Baseline Outcome,Candidate Outcome\n'
    + 'T-001,Passed,Passed\nT-002,Passed,Failed\nT-003,Failed,Passed\nT-004,Failed,Failed\n');
  const flags = ['--pairs', input, '--a-column', 'Baseline Outcome', '--b-column', 'Candidate Outcome',
    '--id-column', 'Test Case ID'];
  const summary = run(...flags, '--horizon', '2');
  assert.equal(summary.status, 0, summary.stderr);
  assert.match(summary.stdout, /Success rates in the file: A 50\.00%, B 50\.00%/);
  const failures = run(...flags, '--failures-csv');
  assert.equal(failures.status, 0, failures.stderr);
  assert.equal(failures.stdout, '\uFEFFdata_pair_index,a,b,case_id\r\n'
    + '2,1,0,T-002\r\n3,0,1,T-003\r\n4,0,0,T-004\r\n');
});

test('CLI scores both columns of an admissions audit with Match and Mismatch', t => {
  const input = sampleFile(t, 'Document ID,Current Audit Result,Proposed Audit Result\n'
    + '00460,Match,Match\n00461,Mismatch,Match\n00462,Match,Mismatch\n00464,Mismatch,Mismatch\n'
    + '00465,Mismatch,Match\n');
  const flags = ['--pairs', input, '--id-column', 'Document ID', '--a-column', 'Current Audit Result',
    '--b-column', 'Proposed Audit Result', '--success-value', 'Match', '--failure-value', 'Mismatch'];
  const summary = run(...flags, '--horizon', '4', '--stride', '2');
  assert.equal(summary.status, 0, summary.stderr);
  assert.match(summary.stdout, /Success rates in the file: A 40\.00%, B 60\.00%/);
  const failures = run(...flags, '--failures-csv');
  assert.equal(failures.status, 0, failures.stderr);
  assert.equal(failures.stdout, '\uFEFFdata_pair_index,a,b,case_id\r\n'
    + '2,0,1,00461\r\n3,1,0,00462\r\n4,0,0,00464\r\n5,0,1,00465\r\n');
});

test('CLI reads a semicolon export without changing decimal commas or case IDs', t => {
  const input = sampleFile(t, 'Ticket;Reader A;Reader B;Reference reading;Note\n'
    + '0008;1;0;123,450;"Confirm; check ""photo"""\n0009;0;0;70,001;"Field\ncheck"\n');
  const result = run('--pairs', input, '--delimiter', 'semicolon', '--a-column', 'Reader A',
    '--b-column', 'Reader B', '--id-column', 'Ticket', '--failures-csv');
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stderr, 'Input columns: A = "Reader A", B = "Reader B", case ID = "Ticket".\n');
  assert.equal(result.stdout, '\uFEFFdata_pair_index,a,b,case_id\r\n1,1,0,0008\r\n2,0,0,0009\r\n');
});

test('CLI reads the tab-delimited timepoint export and groups routes as text', t => {
  const input = sampleFile(t, 'Timepoint ID\tRoute ID\tBaseline Correct\tCandidate Correct\tReview Note\r\n'
    + '07081-18\t007\t1\t1\t"Bay\t2, doors"\r\n07092-18\t007\t0\t1\t\r\n'
    + '21049-10\t021\t1\t0\tDispatch check\r\n');
  const flags = ['--pairs', input, '--delimiter', 'tab', '--id-column', 'Timepoint ID',
    '--a-column', 'Baseline Correct', '--b-column', 'Candidate Correct'];
  const result = run(...flags, '--group-csv', 'Route ID');
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout, '\uFEFFgroup,pairs,a_successes,b_successes,a_success_pct,b_success_pct,discordant\r\n'
    + '007,2,1,2,50.00,100.00,1\r\n021,1,1,0,100.00,0.00,1\r\n');
  const failures = run(...flags, '--failures-csv');
  assert.equal(failures.status, 0, failures.stderr);
  assert.equal(failures.stdout, '\uFEFFdata_pair_index,a,b,case_id\r\n2,0,1,07092-18\r\n3,1,0,21049-10\r\n');
});

test('CLI context preserves an exact shelfmark and accepts an empty field', t => {
  const inputs = [
    ['\uFEFFcase_id,a,b,Shelfmark, Shelfmark ,sample_id,v1_correct\r\n'
      + '0071,0,1,"Caf\u00e9, ""East""\r\nDrawer 007",wrong,wrong,unused\r\n',
    'case_id,context\r\n1,0,1,0071,"Caf\u00e9, ""East""\r\nDrawer 007"\r\n'],
    ['a,b,Shelfmark\r\n1,0,\r\n', 'context\r\n1,1,0,\r\n'],
    ['a,b,Shelfmark\n1,1,0072\n', 'context\r\n'],
  ];
  for (const [data, expected] of inputs) {
    const result = run('--pairs', sampleFile(t, data), '--failures-csv', '--context-column', 'Shelfmark');
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stderr, /context = "Shelfmark"/);
    assert.equal(result.stdout, '\uFEFFdata_pair_index,a,b,' + expected);
  }
});

test('CLI context rejects missing or ambiguous headers without creating partial output', t => {
  const inputs = [
    ['a,b, Shelfmark \n1,0,0071\n', /cannot find exact --context-column header "Shelfmark"/],
    ['a,b,Shelfmark,Shelfmark\r\n1,0,0071,wrong\r\n', /Line 1, column 4: duplicate --context-column header "Shelfmark"/],
    ['a,b,Shelfmark\n1,0\n', /Line 2, column 3 \(Shelfmark\): missing field/],
  ];
  for (const [data, expected] of inputs) {
    const result = run('--pairs', sampleFile(t, data), '--failures-csv', '--context-column', 'Shelfmark');
    assert.equal(result.status, 1, result.stdout);
    assert.equal(result.stdout, '');
    assert.match(result.stderr, expected);
  }
  const result = run('--pairs', sampleFile(t, 'a,b,Shelfmark\n1,0,0071\n'), '--context-column', 'Shelfmark');
  assert.equal(result.status, 1, result.stdout);
  assert.equal(result.stdout, '');
  assert.match(result.stderr, /--context-column requires --failures-csv/);
});

test('CLI tab input keeps empty fields beside quotes and preserves quoted tabs', t => {
  const input = sampleFile(t, '\uFEFFcase_id\ta\tb\tNote\tStation\tTrailing\tv1_correct\tsample_id\r\n'
    + '\r\n0071\t"1"\t0\t\t"Caf\u00e9\tEast, ""Bay 2""\r\nPlatform"\t\t0\twrong\r\n');
  const flags = ['--pairs', input, '--delimiter', 'tab', '--failures-csv'];
  const station = run(...flags, '--context-column', 'Station');
  assert.equal(station.status, 0, station.stderr);
  assert.equal(station.stderr, 'Input columns: A = "a", B = "b", case ID = "case_id", context = "Station".\n');
  assert.equal(station.stdout, '\uFEFFdata_pair_index,a,b,case_id,context\r\n'
    + '1,1,0,0071,"Caf\u00e9\tEast, ""Bay 2""\r\nPlatform"\r\n');
  const empty = run(...flags, '--context-column', 'Trailing');
  assert.equal(empty.status, 0, empty.stderr);
  assert.equal(empty.stdout, '\uFEFFdata_pair_index,a,b,case_id,context\r\n1,1,0,0071,\r\n');
});

test('CLI tab input rejects empty records and locale numbers in outcome fields', t => {
  const inputs = [
    ['a\tb\tNote\r\n1\t0\t\r\n\t\t\r\n', /Line 3, column 1 \(a\): expected 0 or 1/],
    ['a\tb\tNote\n1\t\t"Check"\n', /Line 2, column 2 \(b\): expected 0 or 1/],
    ['a\tb\tNote\r\n1\t1,0\t1,234\r\n', /Line 2, column 2 \(b\): expected 0 or 1/],
    ['a\tb\n1,0\n', /Line 2, column 2 \(b\): missing field.*include a tab/],
    ['a\tb\tNote\n1\t0\t"open\n', /Line 2, column 3 \(Note\): malformed quoted field.*tabs/],
  ];
  for (const [data, expected] of inputs) {
    const result = run('--pairs', sampleFile(t, data), '--delimiter', 'tab', '--failures-csv');
    assert.equal(result.status, 1, result.stdout);
    assert.equal(result.stdout, '');
    assert.match(result.stderr, expected);
  }
});

test('CLI custom outcomes use exact headers with case and whitespace variants in data', t => {
  const input = sampleFile(t, '\uFEFFv1_correct,v1_correct,b,sample_id,case_id,a,Note\r\n'
    + 'Mismatch,Mismatch,Mismatch,wrong,"007, Caf\u00e9", mAtCh ,\r\n');
  const result = run('--pairs', input, '--success-value', 'Match', '--failure-value', 'Mismatch', '--failures-csv');
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stderr, 'Input columns: A = "a", B = "b", case ID = "case_id".\n');
  assert.equal(result.stdout, '\uFEFFdata_pair_index,a,b,case_id\r\n1,1,0,"007, Caf\u00e9"\r\n');
});

test('CLI custom outcomes reject missing, undeclared and ambiguous labels', t => {
  const base = ['--success-value', 'Match', '--failure-value', 'Mismatch', '--failures-csv'];
  for (const outcome of ['', '1', '"1,0"', 'Pending', 'Matched']) {
    const result = run('--pairs', sampleFile(t, `a,b,Note\r\nMatch,${outcome},\r\n`), ...base);
    assert.equal(result.status, 1, result.stdout);
    assert.equal(result.stdout, '');
    assert.match(result.stderr, /Line 2, column 2 \(b\): expected "Match" for success or "Mismatch" for failure/);
  }
  const duplicateAlias = sampleFile(t, 'v1_correct,V1 Correct,b\nMatch,Mismatch,Match\n');
  const ambiguous = run('--pairs', duplicateAlias, ...base);
  assert.equal(ambiguous.status, 1, ambiguous.stdout);
  assert.equal(ambiguous.stdout, '');
  assert.match(ambiguous.stderr, /ambiguous a headers/);

  const input = sampleFile(t, 'a,b\nMatch,Mismatch\n');
  for (const [flags, expected] of [
    [['--success-value', 'Match'], /Provide both --success-value and --failure-value/],
    [['--success-value', ' ', '--failure-value', 'Mismatch'], /with nonblank labels/],
    [['--success-value', 'Match', '--failure-value', ' match '], /must be different/],
  ]) {
    const result = run('--pairs', input, ...flags);
    assert.equal(result.status, 1, result.stdout);
    assert.equal(result.stdout, '');
    assert.match(result.stderr, expected);
  }
  const missingInput = run('--success-value', 'Match', '--failure-value', 'Mismatch');
  assert.equal(missingInput.status, 1, missingInput.stdout);
  assert.equal(missingInput.stdout, '');
  assert.match(missingInput.stderr, /--success-value requires --pairs FILE/);
});

test('CLI custom outcomes read canonically equivalent Unicode labels', t => {
  const input = sampleFile(t, 'a,b,case_id\nRe\u0301vise\u0301,Unreviewed,0071\n');
  const result = run('--pairs', input, '--success-value', 'R\u00e9vis\u00e9',
    '--failure-value', 'Unreviewed', '--failures-csv');
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout, '\uFEFFdata_pair_index,a,b,case_id\r\n1,1,0,0071\r\n');
});

test('CLI custom outcomes reject canonically equivalent success and failure labels', t => {
  const input = sampleFile(t, 'a,b\nR\u00e9vis\u00e9,Re\u0301vise\u0301\n');
  const result = run('--pairs', input, '--success-value', 'R\u00e9vis\u00e9',
    '--failure-value', 'Re\u0301vise\u0301', '--failures-csv');
  assert.equal(result.status, 1, result.stdout);
  assert.equal(result.stdout, '');
  assert.match(result.stderr, /must be different/);
});

test('CLI scores each return disposition against its reviewed row', t => {
  const input = sampleFile(t, '\uFEFFcase_id,v1_correct,v2_correct,a,b,Reviewed Disposition, Reviewed Disposition \r\n'
    + '0001,1,0,RS,RS,RS,SC\r\n0002,1,0,SC,RF,RF,SC\r\n'
    + '0003,0,1,SC,RF,SC,RF\r\n0004,1,1,RF,RV,SC,RF\r\n');
  const flags = ['--pairs', input, '--reference-column', 'Reviewed Disposition'];
  const failures = run(...flags, '--failures-csv', '--context-column', 'Reviewed Disposition');
  assert.equal(failures.status, 0, failures.stderr);
  assert.match(failures.stderr, /A = "a", B = "b", case ID = "case_id", reference = "Reviewed Disposition"/);
  assert.equal(failures.stdout, '\uFEFFdata_pair_index,a,b,case_id,context\r\n'
    + '2,0,1,0002,RF\r\n3,1,0,0003,SC\r\n4,0,0,0004,SC\r\n');

  const reportPath = input + '.md';
  const report = run(...flags, '--report', reportPath, '--rule', 'spending', '--a-name', 'Current', '--b-name', 'Pilot');
  assert.equal(report.status, 0, report.stderr);
  const body = readFileSync(reportPath, 'utf8');
  assert.match(body, /\| Input columns \| .*reference = "Reviewed Disposition"/);
  assert.match(body, /\| Score of 1 \| Exact match to the value in "Reviewed Disposition" on the same row \|/);
  assert.match(body, /\| Full file \| 4 \| 2 \| 2 \(50\.00%\) \| 2 \(50\.00%\) \| 0\.00 \|/);
});

test('CLI grouping handles a single BOM/CRLF pair with exact headers and a quoted label', t => {
  const input = sampleFile(t, '\uFEFFRoute, Route ,a,b,v1_correct,v2_correct,Notes\r\n'
    + '"Café, ""East""\r\nDock",wrong,1,0,unused,unused,\r\n');
  const result = run('--pairs', input, '--group-csv', 'Route');
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stderr, 'Input columns: A = "a", B = "b", group = "Route".\n');
  assert.equal(result.stdout, '\uFEFFgroup,pairs,a_successes,b_successes,a_success_pct,b_success_pct,discordant\r\n'
    + '"Café, ""East""\r\nDock",1,1,0,100.00,0.00,1\r\n');
});

test('CLI grouping rejects duplicate, absent and empty group values without a partial CSV', t => {
  const inputs = [
    ['a,b,Route,Route\n1,0,Urban,Regional\n', /Line 1, column 4: duplicate --group-csv header "Route"/],
    ['a,b, Route \n1,0,Urban\n', /cannot find exact --group-csv header "Route"/],
    ['a,b,Route\r\n1,1,001\r\n0,1," "\r\n', /Line 3, column 3 \(Route\): missing group value/],
  ];
  for (const [data, error] of inputs) {
    const result = run('--pairs', sampleFile(t, data), '--group-csv', 'Route');
    assert.equal(result.status, 1, result.stderr);
    assert.equal(result.stdout, '');
    assert.match(result.stderr, error);
  }
  const input = sampleFile(t, 'a,b,Route\n1,1,Urban\n');
  const conflicting = run('--pairs', input, '--group-csv', 'Route', '--replay-csv');
  assert.equal(conflicting.status, 1, conflicting.stderr);
  assert.equal(conflicting.stdout, '');
  assert.match(conflicting.stderr, /Use --group-csv on its own/);
});

test('CLI grouping rounds a percentage exactly halfway to two decimals', t => {
  const input = sampleFile(t, 'a,b,Route\r\n' + '1,0,007\r\n'.repeat(3) + '0,0,007\r\n'.repeat(3997));
  const result = run('--pairs', input, '--group-csv', 'Route');
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout, '\uFEFFgroup,pairs,a_successes,b_successes,a_success_pct,b_success_pct,discordant\r\n'
    + '007,4000,3,0,0.08,0.00,3\r\n');
});

test('CLI test outcomes honor exact headers and preserve a single non-ASCII test ID', t => {
  const input = sampleFile(t, '\uFEFFsample_id,v1_correct,v1_correct,v2_correct,case_id,a,b,Note\r\n'
    + 'wrong,Failed,Failed,Passed,"Café, 007", PASSED ,fAiLeD,\r\n');
  const result = run('--pairs', input, '--failures-csv');
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stderr, 'Input columns: A = "a", B = "b", case ID = "case_id".\n');
  assert.equal(result.stdout, '\uFEFFdata_pair_index,a,b,case_id\r\n1,1,0,"Café, 007"\r\n');
});

test('CLI test outcomes reject missing and nonfinal statuses after a valid pair', t => {
  for (const outcome of ['', 'Not Executed', 'Passed with warning']) {
    const input = sampleFile(t, `a,b\r\nPassed,Failed\r\nPassed,${outcome}\r\n`);
    const result = run('--pairs', input, '--failures-csv');
    assert.equal(result.status, 1, result.stderr);
    assert.equal(result.stdout, '');
    assert.match(result.stderr, /Line 3, column 2 \(b\): expected 0 or 1, .*passed\/failed/);
  }
  const input = sampleFile(t, 'v1_correct,V1 Correct,b\nPassed,Failed,Passed\n');
  const ambiguous = run('--pairs', input, '--failures-csv');
  assert.equal(ambiguous.status, 1, ambiguous.stderr);
  assert.equal(ambiguous.stdout, '');
  assert.match(ambiguous.stderr, /ambiguous a headers "v1_correct" and "V1 Correct"/);
});

test('CLI semicolon input preserves single-row IDs and group labels with delimiters', t => {
  const input = sampleFile(t, '\uFEFFcase_id;sample_id;a;b;v1_correct;v2_correct;Route;Reading;Note\r\n'
    + '"003; Café, ""East""";wrong;Passed;Failed;0;1;"Café; Dock";1,234;\r\n');
  const flags = ['--pairs', input, '--delimiter', 'semicolon'];
  const failures = run(...flags, '--failures-csv');
  assert.equal(failures.status, 0, failures.stderr);
  assert.equal(failures.stdout, '\uFEFFdata_pair_index,a,b,case_id\r\n1,1,0,"003; Café, ""East"""\r\n');
  const groups = run(...flags, '--group-csv', 'Route');
  assert.equal(groups.status, 0, groups.stderr);
  assert.equal(groups.stdout, '\uFEFFgroup,pairs,a_successes,b_successes,a_success_pct,b_success_pct,discordant\r\n'
    + 'Café; Dock,1,1,0,100.00,0.00,1\r\n');
});

test('CLI semicolon input rejects locale decimals in outcomes and mixed separators', t => {
  const inputs = [
    ['\uFEFF\r\n', /Line 1, column 1: missing CSV header a;b/],
    ['a;Note;b\r\n1;"line one\r\nline two";1,0\r\n', /Line 3, column 3 \(b\): expected 0 or 1/],
    ['a;b;Note\r\n1,0\r\n', /Line 2, column 2 \(b\): missing field.*semicolon/],
    ['a;b;Note\r\n1;0;"unfinished\r\n', /Line 2, column 3 \(Note\): malformed quoted field.*semicolons/],
  ];
  for (const [data, error] of inputs) {
    const result = run('--pairs', sampleFile(t, data), '--delimiter', 'semicolon', '--failures-csv');
    assert.equal(result.status, 1, result.stderr);
    assert.equal(result.stdout, '');
    assert.match(result.stderr, error);
  }
  const input = sampleFile(t, 'a,b\n1,0\n');
  const unknown = run('--pairs', input, '--delimiter', 'pipe', '--failures-csv');
  assert.equal(unknown.status, 1, unknown.stderr);
  assert.equal(unknown.stdout, '');
  assert.match(unknown.stderr, /Use --delimiter comma, --delimiter semicolon, or --delimiter tab/);
  const explicitComma = run('--pairs', input, '--delimiter', 'comma', '--failures-csv');
  assert.equal(explicitComma.status, 0, explicitComma.stderr);
  assert.equal(explicitComma.stdout, run('--pairs', input, '--failures-csv').stdout);
});

test('CLI ignores extra named fields and prefers exact paired headers over aliases', t => {
  const input = sampleFile(t, 'sample_id,v1_correct,Note,v2_correct,case_id,b,a,Timestamp\r\n'
    + 'ignore,unscored,"batch, ""north""",unscored,001,0,1,\r\n'
    + 'ignore,,,ignored,002,1,0,2026-01-01\r\n');
  const result = run('--pairs', input, '--horizon', '2', '--replay-csv');
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stderr, 'Input columns: A = "a", B = "b", case ID = "case_id".\n');
  const [header, first, second] = result.stdout.trimEnd().split('\n');
  assert.match(header, /^horizon,stride,.*first_crossing,case_id$/);
  assert.match(first, /^2,1,0.05,0.6,fixed,1,true,1,1,.*?,001$/);
  assert.match(second, /^2,1,0.05,0.6,fixed,2,true,2,1,.*?,002$/);

  const ambiguous = sampleFile(t, 'v1_correct,V1 Correct,b\n1,0,0\n');
  const rejected = run('--pairs', ambiguous, '--replay-csv');
  assert.equal(rejected.status, 1, rejected.stdout);
  assert.match(rejected.stderr, /ambiguous.*v1_correct.*V1 Correct.*--a-column/i);
});

test('CLI gives literal paired headers precedence over padded variants', t => {
  const input = sampleFile(t, '\uFEFF" a ",a,v1_correct,b,sample_id,Notes\r\n'
    + 'fail,pass,fail,no,QT-001,"West, bench"\r\n');
  const result = run('--pairs', input, '--horizon', '1', '--replay-csv');
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stderr, 'Input columns: A = "a", B = "b", case ID = "sample_id".\n');
  assert.match(result.stdout, /^1,1,0.05,0.6,fixed,1,true,1,1,1,.*?,QT-001$/m);
});

test('CLI rejects two standard variants when the literal paired header is absent', t => {
  const input = sampleFile(t, '" a ",A,b,sample_id\nfail,pass,fail,Q-01\n');
  const result = run('--pairs', input, '--horizon', '1');
  assert.equal(result.status, 1, result.stdout);
  assert.equal(result.stdout, '');
  assert.match(result.stderr, /Line 1, column 2: ambiguous a headers " a " and "A".*Rename.*"a".*--a-column/);
});

test('CLI explicit column names can distinguish surrounding spaces', t => {
  const input = sampleFile(t, '" Candidate ",Candidate,Reference,sample_id\npass,fail,no,QT-002\n');
  const flags = ['--pairs', input, '--b-column', 'Reference', '--horizon', '1', '--replay-csv'];
  const padded = run(...flags, '--a-column', ' Candidate ');
  assert.equal(padded.status, 0, padded.stderr);
  assert.match(padded.stderr, /A = " Candidate "/);
  assert.match(padded.stdout, /^1,1,0.05,0.6,fixed,1,true,1,1,1,.*?,QT-002$/m);
  const plain = run(...flags, '--a-column', 'Candidate');
  assert.equal(plain.status, 0, plain.stderr);
  assert.match(plain.stderr, /A = "Candidate"/);
  assert.match(plain.stdout, /^1,1,0.05,0.6,fixed,1,false,/m);
});

test('CLI keeps quoted multiline metadata within its original pair', t => {
  const input = sampleFile(t, '\uFEFFv2_correct,Notes,sample_id,v1_correct,Measured\r\n'
    + 'FALSE,"First check\r\n\r\nRetest, ""near limit""",lot-0001,PASS,"1,250"\r\n'
    + 'yes,On hold,lot-0002,no,"0,45"\r\n'
    + 'pass,,lot-0003,true,\r\n'
    + '0,Late review,lot-0004,1,1e-15\r\n');
  const result = run('--pairs', input, '--horizon', '3', '--replay-csv');
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /^3,1,0.05,0.6,fixed,1,true,1,1,1,.*?,lot-0001$/m);
  assert.match(result.stdout, /^3,1,0.05,0.6,fixed,3,true,4,2,1,.*?,lot-0004$/m);
  const summary = run('--pairs', input, '--horizon', '3');
  assert.equal(summary.status, 0, summary.stderr);
  assert.match(summary.stdout, /Local replay: 4 pairs, 3 discordant/);
  assert.match(summary.stdout, /A 75.00%, B 50.00%. A minus B: 25.00 percentage points/);
});

test('CLI locates a missing outcome on the physical line after a quoted note', t => {
  const input = sampleFile(t, 'sample_id,Notes,v1_correct,v2_correct\r\n'
    + 'lot-0009,"Initial\r\nRetest",,FALSE\r\n');
  const result = run('--pairs', input);
  assert.equal(result.status, 1, result.stdout);
  assert.equal(result.stdout, '');
  assert.match(result.stderr, /Line 3, column 3 \(v1_correct\).*expected 0 or 1/);
});

test('CLI points out the shared header and both flags when mappings collide', t => {
  const input = sampleFile(t, '\r\nsample_id,Decision,v2_correct\r\nlot-005,FALSE,TRUE\r\n');
  const result = run('--pairs', input, '--a-column', 'Decision', '--b-column', 'Decision');
  assert.equal(result.status, 1, result.stdout);
  assert.equal(result.stdout, '');
  assert.match(result.stderr, /Line 2, column 2 \(Decision\).*distinct columns.*--a-column.*--b-column.*different header/);
});

test('CLI explains how to repair a missing explicit column name', t => {
  const input = sampleFile(t, '\r\nv1_correct,v2_correct,sample_id\r\nTRUE,FALSE,lot-005\r\n');
  const result = run('--pairs', input, '--id-column', 'Run ID');
  assert.equal(result.status, 1, result.stdout);
  assert.equal(result.stdout, '');
  assert.match(result.stderr, /Line 2, column 1: cannot find --id-column header "Run ID".*existing header/);
});

test('CLI explains how to repair a blank explicit column name', t => {
  const input = sampleFile(t, '\r\nv1_correct,v2_correct,sample_id\r\nTRUE,FALSE,lot-005\r\n');
  const result = run('--pairs', input, '--a-column', ' ');
  assert.equal(result.status, 1, result.stdout);
  assert.equal(result.stdout, '');
  assert.match(result.stderr, /Line 2, column 1: --a-column requires a nonblank header name.*existing header/);
});

test('CLI tells users how to re-export a semicolon-separated file', t => {
  const input = sampleFile(t, '\uFEFFsample_id;v1_correct;v2_correct;rate\r\n0001;TRUE;FALSE;0,45\r\n');
  const result = run('--pairs', input);
  assert.equal(result.status, 1, result.stdout);
  assert.equal(result.stdout, '');
  assert.match(result.stderr, /Line 1, column 1: missing required headers a and b.*re-export.*commas between fields/i);
});

test('CLI explains how to repair an unquoted decimal comma', t => {
  const input = sampleFile(t, 'sample_id,v1_correct,v2_correct,rate\r\n0001,TRUE,FALSE,0,45\r\n');
  const result = run('--pairs', input);
  assert.equal(result.status, 1, result.stdout);
  assert.equal(result.stdout, '');
  assert.match(result.stderr, /Line 2, column 5: extra field.*Quote values containing commas/);
});

test('CLI explains how to repair a missing trailing field', t => {
  const input = sampleFile(t, 'sample_id,v1_correct,v2_correct,rate\r\n0001,TRUE,FALSE\r\n');
  const result = run('--pairs', input);
  assert.equal(result.status, 1, result.stdout);
  assert.equal(result.stdout, '');
  assert.match(result.stderr, /Line 2, column 4 \(rate\): missing field.*include a comma for an empty field/);
});

test('CLI replays case IDs in either column position and matches the first crossing found by enumeration', t => {
  const cases = [
    ['CMP-0001', 1, 0],
    ['CMP-0002', 1, 1],
    ['1,000', 0, 1],
    ...Array.from({ length: 7 }, (_, i) => [`CMP-000${i + 4}`, 1, 0]),
    ['CMP-011, "north"', 1, 0],
    ['CMP-0012', 1, 0],
    ['000013', 1, 0],
  ];

  let discordances = 0;
  let aWins = 0;
  let first;
  for (const [index, [id, a, b]] of cases.entries()) {
    if (a === b) continue;
    discordances++;
    aWins += a;
    if (discordances % 2 !== 0) continue;

    // Every ordering of the discordant signs is equally likely under the null.
    const paths = 2 ** discordances;
    const observedImbalance = Math.abs(2 * aWins - discordances);
    let extreme = 0;
    for (let code = 0; code < paths; code++) {
      const wins = code.toString(2).replaceAll('0', '').length;
      if (Math.abs(2 * wins - discordances) >= observedImbalance) extreme++;
    }
    const p = extreme / paths;
    if (p <= 0.05) {
      first = { id, pair: index + 1, discordances, aWins, p };
      break;
    }
  }
  assert.deepEqual(first, { id: 'CMP-011, "north"', pair: 11, discordances: 10, aWins: 9, p: 0.021484375 });

  for (const idFirst of [true, false]) {
    const header = idFirst ? ' " Case_ID " , A , b ' : ' A , b , " Case_ID " ';
    const rows = cases.map(([id, a, b]) => {
      const quotedId = `"${id.replaceAll('"', '""')}"`;
      return (idFirst ? [quotedId, a, b] : [a, b, quotedId]).join(',');
    });
    rows.splice(2, 0, '');
    const input = sampleFile(t, ['\uFEFF', header, ...rows, ''].join('\r\n'));
    const flags = ['--horizon', '14', '--stride', '2', '--pairs', input];

    const summary = run(...flags);
    assert.equal(summary.status, 0, summary.stderr);
    assert.match(summary.stdout, /Final look only +Final look not reached/);
    assert.match(summary.stdout, /Choosing or changing the plan after seeing outcomes makes the replay exploratory/);
    assert.ok(!summary.stdout.includes('local-pairs.csv'));
    const firstLine = summary.stdout.split('\n').find(line => line.startsWith('Repeated peeking  First rejects'));
    assert.equal(firstLine, `Repeated peeking  First rejects in favor of A at discordance ${first.discordances} (data pair ${first.pair}, case_id ${JSON.stringify(first.id)}, 9 A wins and 1 B wins)`);

    const exported = run(...flags, '--replay-csv');
    assert.equal(exported.status, 0, exported.stderr);
    const [columns, ...records] = exported.stdout.trimEnd().split('\n');
    assert.equal(columns.split(',').at(-1), 'case_id');
    const findNaive = n => records.find(line => line.startsWith(`14,2,0.05,0.6,naive,${n},`)).split(',');
    const crossing = findNaive(first.discordances);
    assert.deepEqual(crossing.slice(5, 10), [String(first.discordances), 'true', String(first.pair), String(first.aWins), String(first.p)]);
    assert.equal(crossing[13], 'true');
    assert.equal(crossing.slice(14).join(','), '"CMP-011, ""north"""');
    assert.equal(findNaive(2).slice(14).join(','), '"1,000"');
    assert.deepEqual(findNaive(12).slice(13), ['false', '000013']);
    assert.deepEqual(findNaive(14).slice(13), ['', '']);
  }
});

test('CLI names the paired file and locates invalid case_id CSV fields', t => {
  for (const [contents, message] of [
    ['case_id,a,b\r\nCMP-001,1,0\r\n\r\n" ",0,1\r\n', /Line 4, column 1 \(case_id\).*\b(?:add|enter|provide|use)\b/i],
    ['a,b,case_id\n1,0\n', /Line 2, column 3 \(case_id\).*missing field/i],
    ['case_id,a,b\nCMP-001,"1,000",0\n', /Line 2, column 2 \(a\).*expected 0 or 1/i],
    ['a,b,case_id\n1,0,CMP-001,active\n', /Line 2, column 4.*extra field.*number of fields in the header/i],
  ]) {
    const input = sampleFile(t, contents);
    const result = run('--replay-csv', '--horizon', '8', '--pairs', input);
    assert.equal(result.status, 1, result.stdout);
    assert.equal(result.stdout, '');
    assert.ok(result.stderr.includes(JSON.stringify(input)), result.stderr);
    assert.match(result.stderr, message);
  }
});

test('CLI lists both missing paired headers and explains how to keep the ID', t => {
  const input = sampleFile(t, 'id,model_a_correct,model_b_correct\n001,1,0\n');
  const result = run('--pairs', input);
  assert.equal(result.status, 1, result.stdout);
  assert.equal(result.stdout, '');
  assert.ok(result.stderr.includes(JSON.stringify(input)), result.stderr);
  assert.match(result.stderr, /Line 1, column 1: missing required headers a and b\./);
  assert.match(result.stderr, /select them with --a-column and --b-column/);
  assert.match(result.stderr, /--id-column to include case IDs/);
  assert.match(result.stderr, /"case_id,a,b"/);
});

test('CLI rejects duplicate case IDs unless reuse is confirmed', t => {
  const input = sampleFile(t, 'a,b,case_id\r\n1,0,INSP-0007\r\n\r\n' + '1,0,"INSP-0007"\r\n'.repeat(5));
  const flags = ['--horizon', '6', '--stride', '6', '--pairs', input];
  const rejected = run(...flags);
  assert.equal(rejected.status, 1, rejected.stdout);
  assert.equal(rejected.stdout, '');
  assert.ok(rejected.stderr.includes(JSON.stringify(input)), rejected.stderr);
  assert.match(rejected.stderr, /Line 4, column 3 \(case_id\): duplicate case ID "INSP-0007".*line 2.*remove.*unique/i);
  assert.match(rejected.stderr, /--allow-duplicate-case-ids/);

  const confirmed = run(...flags, '--allow-duplicate-case-ids');
  assert.equal(confirmed.status, 0, confirmed.stderr);
  assert.match(confirmed.stdout, /Final look only +First rejects in favor of A at discordance 6 \(data pair 6, case_id "INSP-0007", 6 A wins and 0 B wins\)/);
  assert.match(run('--allow-duplicate-case-ids').stderr, /--allow-duplicate-case-ids requires --pairs FILE/);
});

test('CLI rejects invalid UTF-8 with the file, line, and character column', t => {
  const prefix = 'case_id,a,b\nX1,1,0\nX2,1,0\nX3,1,0\nX4,1,0\nX5,1,0\nCaf';
  const flags = ['--horizon', '6', '--stride', '6', '--pairs'];
  const invalidFiles = [
    [Buffer.from(prefix + '\xe9,1,0\n', 'latin1'), 7, 4],
    [Buffer.concat([Buffer.from('\uFEFF\r\ncase_id,a,b\r\n\u732b\u{1f600}'), Buffer.from([0x80]), Buffer.from(',1,0')]), 3, 3],
    [Buffer.concat([Buffer.from('a,b,case_id\r1,0,x'), Buffer.from([0xef, 0xbf])]), 2, 6],
  ];
  for (const [contents, line, column] of invalidFiles) {
    const input = sampleFile(t, contents);
    const result = run(...flags, input);
    assert.equal(result.status, 1, result.stdout);
    assert.equal(result.stdout, '');
    assert.ok(result.stderr.includes(JSON.stringify(input)), result.stderr);
    assert.match(result.stderr, new RegExp(`Line ${line}, character column ${column}: invalid UTF-8.*save.*UTF-8`, 'i'));
  }

  const valid = sampleFile(t, prefix + '\u00e9\ufffd,1,0\n');
  const result = run(...flags, valid);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /case_id "Caf\u00e9\ufffd"/);
});

test('CLI keeps the case_id export column when no look is reached', t => {
  const input = sampleFile(t, 'a,b,case_id\n1,1,007\n0,0,008\n');
  const result = run('--replay-csv', '--horizon', '6', '--stride', '2', '--pairs', input);
  assert.equal(result.status, 0, result.stderr);
  const [header, ...lines] = result.stdout.trimEnd().split('\n');
  assert.equal(header.split(',').at(-1), 'case_id');
  assert.equal(lines.length, 12);
  for (const line of lines) {
    const fields = line.split(',');
    assert.equal(fields[6], 'false');
    assert.equal(fields.length, 15);
    assert.equal(fields.at(-1), '');
  }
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

test('CLI replay numbers data pairs across blank lines and distinguishes A/B totals', t => {
  const input = sampleFile(t, 'a,b\n1,0\n\n1,0\n1,0\n \n1,0\n1,0\n1,0\n1,0\n0,1\n');
  const result = run('--horizon', '6', '--pairs', input);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /Repeated peeking +First rejects in favor of A at discordance 6 \(data pair 6, 6 A wins and 0 B wins\)/);
  assert.match(result.stdout, /Discordant wins in the file: 7 A, 1 B\. Discordant wins within the plan: 6 A, 0 B\./);
  assert.match(result.stdout, /--replay-csv > replay\.csv/);
});

test('CLI reports success rates and their difference across all pairs beyond the replay horizon', () => {
  const input = fileURLToPath(new URL('../examples/battery-pairs.csv', import.meta.url));
  const result = run('--horizon', '25', '--stride', '25', '--pairs', input);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /691 pairs, 493 discordant, 25 within the plan/);
  assert.match(result.stdout, /^Success rates in the file: A 25\.33%, B 91\.46%\. A minus B: -66\.14 percentage points\.$/m);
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

test('CLI keeps decimal alpha on both sides of an exact threshold', () => {
  const flags = ['--horizon', '5', '--stride', '5'];
  const below = '0.062499999999999999';
  for (const [alpha, mass] of [[below, 0], ['0.0625', 0.0625], ['0.062500000000000001', 0.0625]]) {
    const result = run('--csv', ...flags, '--alpha', alpha);
    assert.equal(result.status, 0, result.stderr);
    const fixed = result.stdout.split('\n')[1].split(',');
    assert.equal(fixed[2], alpha);
    assert.equal(Number(fixed[8]), mass, `alpha ${alpha}`);
  }
  const precise = run(...flags, '--alpha', below);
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

test('CLI rejects invalid settings and malformed input before emitting CSV', t => {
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
});

test('CLI names the oversized paired file and explains how to prepare a smaller replay', t => {
  const input = sampleFile(t, 'a,b\n1,0\n');
  truncateSync(input, 4 * 1024 * 1024 + 1);
  const result = run('--csv', '--pairs', input);
  assert.equal(result.status, 1);
  assert.equal(result.stdout, '');
  assert.ok(result.stderr.includes(`The paired CSV ${JSON.stringify(input)} exceeds the 4 MiB limit.`));
  assert.match(result.stderr, /Export a smaller CSV with one row per matched case\. You can omit unused columns to reduce its size\./);
});
