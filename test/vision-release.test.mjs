import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const script = fileURLToPath(new URL('../scripts/vision-pairs.mjs', import.meta.url));
const header = ' QC Completed UTC ,Part_Serial,PRESS ID,Production_Shift,Lot_ID,Drawing_No,CMM_Burr_um,Trial_Burr_um,Current_Burr_um';
const columns = {
  time: 'QC_Completed_UTC', part: 'Part_Serial', line: 'Press_ID', shift: 'Production_Shift',
  lot: 'Lot_ID', item: 'Drawing_No', reference: 'CMM_Burr_um', a: 'Trial_Burr_um', b: 'Current_Burr_um',
};
const inspections = [
  '12/1/2026 9:12:00,"00012,1",P-12,Day,"L,01",00072,80.2,79.8,80.4',
  '2026-12-01T09:10:00Z,00013,P-12,Day,L-01,00072,79.5,75,90',
  '2026-12-01T09:16:00Z,00014,P-12,Day,L-02,00073,"1,250.5",79.9,79.7',
  '2026-12-01T09:20:00Z,00015,P-12,Day,L-02,00073,79.4,79.4,79.4',
  '2026-12-02,00016,P-18,Night,L-03,00074,80,80,80',
  '2026-12-02T00:05:00Z,00017,P-18,Night,L-03,00074,72,72,72',
];
const schedule = '\uFEFF\r\n LiNe , sHiFt \r\nP-18,Night\r\n\r\nP-24,Night\r\nP-12,Day\r\n';
const labels = ['--grouped', '--a-name', 'FW-3.8.2, trial', '--b-name', 'FW-3.7.6'];
const limits = ['--max-missed-reject-pct', '100', '--max-false-reject-pct', '0', '--min-reference-parts', '1'];
const summaryHeader = 'Line,Shift,Reference rejects,A missed rejects,B missed rejects,Reference passes,A false rejects,B false rejects,A limit check';
const detailMeasures = 'Error,Version with error,Reference reading (µm),A reading (µm),B reading (µm),Reference distance to threshold (µm)';

function files(t, data = inspections, shiftCsv = schedule) {
  const dir = mkdtempSync(join(tmpdir(), 'crosslook-release-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const input = join(dir, 'mes.csv');
  const map = join(dir, 'columns.json');
  const shifts = join(dir, 'scheduled-shifts.csv');
  writeFileSync(input, `\uFEFF${[header, '', ...data, ''].join('\r\n')}`);
  writeFileSync(map, JSON.stringify(columns));
  writeFileSync(shifts, shiftCsv);
  const run = (file, ...options) => spawnSync(process.execPath, [
    script, input, '--mapping', map, '--threshold-um', '80', '--output', file, ...options,
  ], { encoding: 'utf8', env: { ...process.env, LC_ALL: 'C' } });
  return { dir, input, map, shifts, run };
}

function readCsvLines(path) {
  const text = readFileSync(path, 'utf8');
  assert.equal(text.charCodeAt(0), 0xFEFF);
  assert.ok(text.endsWith('\r\n'));
  return text.slice(1, -2).split('\r\n');
}

function normalized(path) {
  return path.replaceAll('\\', '/');
}

test('a missing planned shift holds the Markdown review when the received shifts meet their limits', t => {
  const { dir, shifts, run } = files(t);
  const output = join(dir, 'monthly.md');
  const result = run(output, ...labels, ...limits, '--scheduled-shifts', shifts);
  assert.equal(result.status, 0, result.stderr);
  const [conclusion, destination] = result.stdout.trimEnd().split(/\r?\n/);
  assert.match(conclusion, /^Hold for review: 1 of 3 planned line and shift groups flagged \(1 missing export\)\./);
  assert.match(conclusion, /Received 2 of 3 planned line and shift groups\./);
  assert.equal(normalized(destination), `Wrote ${normalized(output)}`);
  const report = readFileSync(output, 'utf8');
  assert.match(report, /scheduled-shifts\.csv/);
  // P-12 has two reference rejects and two passes. A misses both rejects.
  // B misses only 00014 and falsely rejects only 00013. P-18 has one of each and no errors.
  const orderedRows = [
    '| P-18 | Night | 0 / 1 | 0 / 1 | 0 / 1 | 0 / 1 | Within limits |',
    '| P-24 | Night | 0 / 0 | 0 / 0 | 0 / 0 | 0 / 0 | Missing export |',
    '| P-12 | Day | 2 / 2 | 1 / 2 | 0 / 2 | 1 / 2 | Within limits |',
  ];
  const positions = orderedRows.map(row => report.indexOf(row));
  assert.ok(positions[0] >= 0 && positions[0] < positions[1] && positions[1] < positions[2]);
  assert.deepEqual(readdirSync(dir).sort(), ['columns.json', 'mes.csv', 'monthly.md', 'scheduled-shifts.csv']);
});

test('a received but unscheduled group holds the review and keeps its exact shift key', t => {
  const unexpected = '2026-12-03,00018,P-18,"night ",L-03,00074,82,82,82';
  const { dir, shifts, run } = files(t, [...inspections, unexpected], 'Line,Shift\nP-18,Night\nP-12,Day\n');
  const output = join(dir, 'monthly.csv');
  const result = run(output, ...labels, ...limits, '--scheduled-shifts', shifts, '--split-csv');
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /^Hold for review:/);
  assert.match(result.stdout, /Received 2 of 2 planned line and shift groups\./);
  const summary = readCsvLines(output);
  assert.deepEqual(summary.slice(-3), [
    'P-18,Night,1,0,0,1,0,0,Within limits',
    'P-12,Day,2,2,1,2,0,1,Within limits',
    'P-18,"night ",1,0,0,0,0,0,Not on schedule',
  ]);
});

test('a scheduled CSV can also be kept in one handoff file', t => {
  const { dir, shifts, run } = files(t);
  const output = join(dir, 'monthly.csv');
  const result = run(output, ...labels, ...limits, '--scheduled-shifts', shifts);
  assert.equal(result.status, 0, result.stderr);
  const csv = readCsvLines(output);
  assert.ok(csv.some(line => line.includes('Received 2 of 3 planned line and shift groups')));
  assert.ok(csv.includes(summaryHeader));
  assert.ok(csv.includes('P-24,Night,0,0,0,0,0,0,Missing export'));
  assert.deepEqual(readdirSync(dir).sort(), ['columns.json', 'mes.csv', 'monthly.csv', 'scheduled-shifts.csv']);
});

test('split delivery keeps a rectangular summary and traceable parts with independent run details', t => {
  const { dir, shifts, input, map, run } = files(t);
  const summary = join(dir, 'monthly.csv');
  const parts = join(dir, 'monthly-parts.csv');
  const details = join(dir, 'monthly-run.md');
  const result = run(summary, ...labels, ...limits, '--max-missed-reject-pct', '50', '--scheduled-shifts', shifts, '--split-csv');
  assert.equal(result.status, 0, result.stderr);
  const [conclusion, ...destinations] = result.stdout.trimEnd().split(/\r?\n/);
  assert.match(conclusion, /^Hold for review: 2 of 3 planned line and shift groups flagged \(1 missing export\)\./);
  assert.deepEqual(destinations.map(normalized), [summary, parts, details].map(path => `Wrote ${normalized(path)}`));
  assert.deepEqual(readCsvLines(summary), [
    summaryHeader,
    'Full file,,3,2,1,3,0,1,',
    'P-18,Night,1,0,0,1,0,0,Within limits',
    'P-24,Night,0,0,0,0,0,0,Missing export',
    'P-12,Day,2,2,1,2,0,1,Missed reject limit exceeded',
  ]);
  assert.deepEqual(readCsvLines(parts), [
    `Part ID,Line,Shift,Lot,Item,${detailMeasures}`,
    '00013,P-12,Day,L-01,00072,False reject,FW-3.7.6,79.5,75,90,0.5',
    '"00012,1",P-12,Day,"L,01",00072,Missed reject,"FW-3.8.2, trial",80.2,79.8,80.4,0.2',
    '00014,P-12,Day,L-02,00073,Missed reject,"FW-3.8.2, trial and FW-3.7.6",1250.5,79.9,79.7,1170.5',
  ]);
  const report = readFileSync(details, 'utf8');
  for (const source of [input, map, shifts]) {
    const digest = createHash('sha256').update(readFileSync(source)).digest('hex');
    assert.ok(report.includes(digest));
  }
  assert.match(report, /Hold for review:/);
  assert.match(report, /Received 2 of 3 planned line and shift groups/);
  assert.match(report, /80 µm/);
  assert.match(report, /\| A missed reject limit \| 50% of reference rejects \|/);
  assert.match(report, /\| A false reject limit \| 0% of reference passes \|/);
  assert.match(report, /\| Minimum per line and shift \| 1 reference rejects? and 1 reference pass(?:es)? \|/);
  assert.match(report, /FW-3\.8\.2, trial/);
  assert.match(report, /FW-3\.7\.6/);
  assert.doesNotMatch(report, /\| P-24 \||00013/);
});

test('split handoff also works with a replay and without monthly limits', t => {
  const { dir, run } = files(t);
  const output = join(dir, 'replay.csv');
  const result = run(output, ...labels, '--handoff', '--split-csv', '--rule', 'fixed', '--horizon', '10', '--stride', '2');
  assert.equal(result.status, 0, result.stderr);
  const [head, totals] = readCsvLines(output);
  assert.equal(head, summaryHeader.replace(',A limit check', ''));
  assert.equal(totals, 'Full file,,3,2,1,3,0,1');
  const report = readFileSync(join(dir, 'replay-run.md'), 'utf8');
  assert.match(report, /Final look not reached\./);
  assert.doesNotMatch(report, /Scheduled shifts file|A missed reject limit/);
});

test('split CSV has a usable header with no errors and omits empty optional trace columns', t => {
  const cleanParts = ['2026-12-02,00016,P-18,Night,"  ",,80,80,80', '2026-12-02,00017,P-18,Night,,,72,72,72'];
  const { dir, shifts, run } = files(t, cleanParts, 'Line,Shift\nP-18,Night\n');
  const output = join(dir, 'clean.csv');
  const result = run(output, ...labels, ...limits, '--scheduled-shifts', shifts, '--split-csv');
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /^Within limits:/);
  assert.match(result.stdout, /Received 1 of 1 planned line and shift groups\./);
  assert.deepEqual(readCsvLines(join(dir, 'clean-parts.csv')), [`Part ID,Line,Shift,${detailMeasures}`]);
});

test('a header-only MES export lists every scheduled shift as missing', t => {
  const { dir, shifts, run } = files(t, []);
  const output = join(dir, 'waiting.csv');
  const result = run(output, ...labels, ...limits, '--scheduled-shifts', shifts, '--split-csv');
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /3 missing exports?\)/);
  assert.match(result.stdout, /Received 0 of 3 planned line and shift groups\./);
  const [, totals, ...groups] = readCsvLines(output);
  assert.equal(totals, 'Full file,,0,0,0,0,0,0,');
  assert.deepEqual(groups, ['P-18,Night', 'P-24,Night', 'P-12,Day'].map(key => `${key},0,0,0,0,0,0,Missing export`));
});

test('bad schedules identify the input, physical location, and a correction', t => {
  for (const [data, diagnostic] of [
    ['\uFEFF\nLine,Line,Shift\nP-18,P-24,Night\n', /Line 2, column 2.*duplicate.*keep/i],
    ['Line,Wrong\nP-18,Night\n', /Line 1, column \d+.*(?:shift.*add|add.*shift)/i],
    ['Line,Shift\n\nP-18,\n', /Line 3, column 2.*(?:enter|add).*shift/i],
    ['Line,Shift\r\nP-18,Night\r\n\r\nP-18,Night\r\n', /Line 4, column 2.*duplicate.*(?:line 2|keep)/i],
    ['Line,Shift\nP-18,"Night', /Line 2, column 2.*malformed.*quotes/i],
    ['Line,Shift\n\n', /Line 2, column 1.*add/i],
  ]) {
    const { dir, shifts, run } = files(t, inspections, data);
    const result = run(join(dir, 'monthly.csv'), ...labels, ...limits, '--scheduled-shifts', shifts, '--split-csv');
    assert.equal(result.status, 1, result.stderr);
    assert.equal(result.stdout, '');
    assert.match(result.stderr, /scheduled-shifts\.csv/);
    assert.match(result.stderr, diagnostic);
    assert.deepEqual(readdirSync(dir).sort(), ['columns.json', 'mes.csv', 'scheduled-shifts.csv']);
  }
});

test('review options reject unsupported combinations before writing anything', t => {
  const { dir, shifts, run } = files(t);
  for (const [extension, options, diagnostic] of [
    ['csv', ['--scheduled-shifts', shifts], /--grouped/],
    ['csv', [...labels, '--scheduled-shifts', shifts], /--max-missed-reject-pct|limits/i],
    ['md', [...labels, ...limits, '--split-csv'], /\.csv/],
    ['csv', [...labels, '--split-csv'], /--handoff|limits/i],
  ]) {
    const result = run(join(dir, `monthly.${extension}`), ...options);
    assert.equal(result.status, 1, result.stderr);
    assert.equal(result.stdout, '');
    assert.match(result.stderr, diagnostic);
  }
  assert.deepEqual(readdirSync(dir).sort(), ['columns.json', 'mes.csv', 'scheduled-shifts.csv']);
});

test('a run-details collision rolls back the split summary and parts', t => {
  const { dir, shifts, run } = files(t);
  const keep = join(dir, 'monthly-run.md');
  writeFileSync(keep, 'Keep these run details.');
  const result = run(join(dir, 'monthly.csv'), ...labels, ...limits, '--scheduled-shifts', shifts, '--split-csv');
  assert.equal(result.status, 1, result.stderr);
  assert.equal(result.stdout, '');
  assert.match(result.stderr, /monthly-run\.md.*already exists/);
  assert.equal(readFileSync(keep, 'utf8'), 'Keep these run details.');
  assert.deepEqual(readdirSync(dir).sort(), ['columns.json', 'mes.csv', 'monthly-run.md', 'scheduled-shifts.csv']);
});
