import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { parsePairsCsv } from '../docs/engine.mjs';

const script = fileURLToPath(new URL('../scripts/vision-pairs.mjs', import.meta.url));
const headers = ' QA Completed UTC , Part_Serial , EQUIPMENT ID ,Shift,Lot_ID,Item_No,Metrology_Burr_um,Cam_3_3_Burr_um, Cam 3 4 Burr UM ';
const rows = [
  '2026-12-01T09:00:08Z," 0008, part|<X> ",Press-07,Night,"LOT,03",00042,"1,250.5",79,100',
  '12/1/2026 9:00:01,P-01,Press-07,Night,LOT-01,ITEM-1,79,80,20',
  '2026-12-01T09:00:02Z,P-02,Press-07,Day,LOT-02,ITEM-1,100,79,80',
  '2026-12-01T09:00:03Z,P-03,Press-08,Night,LOT-01,ITEM-2,70,81,70',
  '2026-12-01T09:00:04Z,P-04,Press-07,Night,LOT-01,ITEM-1,80,79,80',
  '2026-12-01T09:00:05Z,P-05,Press-07,Day,LOT-02,ITEM-1,70,120,70',
  '2026-12-01T09:00:06Z,P-06,Press-08,Night,LOT-01,ITEM-2,90,79,80',
  '2026-12-01T09:00:07Z,P-07,Press-07,Night,LOT-01,ITEM-1,30,90,40',
  '2026-12-01T09:00:09Z,P-09,Press-07,Night,LOT-01,ITEM-1,80,80,79',
  '2026-12-01T09:00:10Z,P-10,Press-07,Night,LOT-01,ITEM-1,70,70,90',
  '2026-12-01T09:00:11Z,P-11,Press-07,Day,LOT-02,ITEM-1,80,79,79',
  '2026-12-01T09:00:12Z,P-12,Press-08,Night,LOT-01,ITEM-2,10,88,88',
  '2026-12-01T09:00:13Z,P-13,Press-08,Day,LOT-02,ITEM-2,55,55,55',
];
const inspections = ['\uFEFF', headers, '', ...rows, ''].join('\r\n');
const columns = {
  time: 'QA_Completed_UTC', part: 'PART SERIAL', line: 'Equipment_ID', shift: 'shift',
  lot: 'Lot_ID', item: 'Item_No', reference: 'Metrology_Burr_um', a: 'Cam_3_4_Burr_um', b: 'Cam_3_3_Burr_um',
};
const signoff = ['--grouped', '--rule', 'spending', '--horizon', '12', '--stride', '4',
  '--a-name', 'Vision v3.4', '--b-name', 'Vision v3.3'];

function files(t, data = inspections, mapping = columns) {
  const directory = mkdtempSync(join(tmpdir(), 'crosslook-signoff-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const input = join(directory, 'mes.csv');
  const mapFile = join(directory, 'columns.json');
  writeFileSync(input, data);
  writeFileSync(mapFile, JSON.stringify(mapping));
  return { directory, input, mapFile };
}

function run({ input, mapFile }, output, ...flags) {
  const mapping = mapFile ? ['--mapping', mapFile] : [];
  return spawnSync(process.execPath, [script, input, ...mapping,
    '--threshold-um', '80', ...flags, '--output', output], {
    encoding: 'utf8', env: { ...process.env, LC_ALL: 'C' },
  });
}

test('signoff Markdown puts the time-ordered crossing next to hand-counted error rates', t => {
  const paths = files(t);
  const output = join(paths.directory, 'signoff.md');
  const result = run(paths, output, ...signoff);
  assert.equal(result.status, 0, result.stderr);
  const [conclusion, destination] = result.stdout.trimEnd().split(/\r?\n/);
  // The first eight parts all favor A. Two unanimous tails at look 4 cost 2/16,
  // above the available 0.05*4/12. At look 8 they cost 2/256, within the budget.
  assert.match(conclusion, /^Alpha spending: First crossing favors A at data pair 8\./);
  assert.equal(destination.replaceAll('\\', '/'), `Wrote ${output.replaceAll('\\', '/')}`);
  const report = readFileSync(output, 'utf8');
  assert.match(report, /First crossing favors A at data pair 8\./);
  assert.match(report, /mes\.csv/);
  assert.match(report, /80 µm/);
  assert.match(report, /Vision v3\.4/);
  assert.match(report, /Vision v3\.3/);
  assert.match(report, /\| Line \| Shift \| A missed rejects \| B missed rejects \| A false rejects \| B false rejects \|/);
  // Reference rejects are 02, 04, 06, 08, 09 and 11. A misses 09 and 11.
  // A falsely rejects 10 and 12. B misses all rejects except 09 and falsely
  // rejects 01, 03, 05, 07 and 12. Press-08 Day has no reference rejects.
  for (const line of [
    '| Full file |  | 2 / 6 | 5 / 6 | 2 / 7 | 5 / 7 |',
    '| Press-07 | Night | 1 / 3 | 2 / 3 | 1 / 3 | 2 / 3 |',
    '| Press-07 | Day | 1 / 2 | 2 / 2 | 0 / 1 | 1 / 1 |',
    '| Press-08 | Night | 0 / 1 | 1 / 1 | 1 / 2 | 2 / 2 |',
    '| Press-08 | Day | 0 / 0 | 0 / 0 | 0 / 1 | 0 / 1 |',
  ]) assert.ok(report.includes(line), line);
  assert.match(report, /0008, part&#124;&lt;X&gt; .*\| Press-07 \| Night \| LOT,03 \| 00042 \| Missed reject \| B \| 1250\.5 \/ 100 \/ 79 \|/);
  assert.ok(report.includes('| P-11 | Press-07 | Day | LOT-02 | ITEM-1 | Missed reject | A and B | 80 / 79 / 79 |'));
  assert.ok(report.includes('| P-12 | Press-08 | Night | LOT-01 | ITEM-2 | False reject | A and B | 10 / 88 / 88 |'));
  assert.ok(!report.includes('| P-13 |'));
  assert.deepEqual(readdirSync(paths.directory).sort(), ['columns.json', 'mes.csv', 'signoff.md']);
});

test('grouped Markdown without a plan reports only inspection counts and parts', t => {
  const paths = files(t);
  const output = join(paths.directory, 'review.md');
  const result = run(paths, output, '--grouped', '--a-name', 'Vision v3.4', '--b-name', 'Vision v3.3');
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout.split(/\r?\n/)[0], 'Full file: A missed 2 of 6 rejects and falsely rejected 2 of 7 passes. B missed 5 of 6 rejects and falsely rejected 5 of 7 passes.');
  const report = readFileSync(output, 'utf8');
  assert.match(report, /^# Vision inspection review\n/);
  assert.ok(report.includes('| A version | Vision v3.4 |'));
  assert.ok(report.includes('| B version | Vision v3.3 |'));
  assert.ok(report.includes('| Full file |  | 2 / 6 | 5 / 6 | 2 / 7 | 5 / 7 |'));
  assert.ok(report.includes('| Press-07 | Night | 1 / 3 | 2 / 3 | 1 / 3 | 2 / 3 |'));
  assert.ok(report.includes('| P-11 | Press-07 | Day | LOT-02 | ITEM-1 | Missed reject | A and B | 80 / 79 / 79 |'));
  assert.doesNotMatch(report, /\| Rule \||False-positive target|Planned checks|Checks observed|crossing/i);
});

test('signoff CSV separates counts and denominators from parts with trace keys and readings', t => {
  const paths = files(t);
  const output = join(paths.directory, 'signoff.csv');
  const parts = join(paths.directory, 'signoff-parts.csv');
  const result = run(paths, output, ...signoff);
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(result.stdout.trimEnd().replaceAll('\\', '/').split(/\r?\n/).slice(1), [
    `Wrote ${output.replaceAll('\\', '/')}`, `Wrote ${parts.replaceAll('\\', '/')}`,
  ]);
  const csv = readFileSync(output, 'utf8');
  assert.equal(csv.charCodeAt(0), 0xFEFF);
  const [header, ...lines] = csv.slice(1).trimEnd().split('\r\n');
  assert.equal(header, 'Line,Shift,Reference rejects,A missed rejects,B missed rejects,Reference passes,A false rejects,B false rejects');
  assert.deepEqual(lines, [
    'Full file,,6,2,5,7,2,5',
    'Press-07,Night,3,1,2,3,1,2',
    'Press-07,Day,2,1,2,1,0,1',
    'Press-08,Night,1,0,1,2,1,2',
    'Press-08,Day,0,0,0,1,0,0',
  ]);
  const detail = readFileSync(parts, 'utf8');
  assert.equal(detail.charCodeAt(0), 0xFEFF);
  const [detailHeader, ...detailRows] = detail.slice(1).trimEnd().split('\r\n');
  assert.equal(detailHeader, 'Part ID,Line,Shift,Lot,Item,Error,Vision,Readings (reference / A / B in µm)');
  assert.equal(detailRows.length, 12);
  assert.ok(detailRows.includes('" 0008, part|<X> ",Press-07,Night,"LOT,03",00042,Missed reject,B,1250.5 / 100 / 79'));
  assert.ok(detailRows.includes('P-11,Press-07,Day,LOT-02,ITEM-1,Missed reject,A and B,80 / 79 / 79'));
});

test('grouped CSV needs no version labels or replay plan and omits the parts file when there are no errors', t => {
  const paths = files(t, [headers, rows.at(-1)].join('\n'));
  const output = join(paths.directory, 'no-errors.csv');
  const result = run(paths, output, '--grouped');
  assert.equal(result.status, 0, result.stderr);
  assert.match(readFileSync(output, 'utf8'), /\r\nPress-08,Day,0,0,0,1,0,0\r\n$/);
  assert.deepEqual(readdirSync(paths.directory).sort(), ['columns.json', 'mes.csv', 'no-errors.csv']);
});

test('signoff parts CSV omits unused trace columns and never overwrites an existing companion', t => {
  const paths = files(t, inspections, Object.fromEntries(Object.entries(columns).filter(([key]) => !['lot', 'item'].includes(key))));
  const output = join(paths.directory, 'check.csv');
  const parts = join(paths.directory, 'check-parts.csv');
  writeFileSync(parts, 'Keep this list.');
  const collision = run(paths, output, ...signoff);
  assert.equal(collision.status, 1, collision.stdout);
  assert.match(collision.stderr, /check-parts\.csv.*already exists/);
  assert.equal(readFileSync(parts, 'utf8'), 'Keep this list.');
  assert.deepEqual(readdirSync(paths.directory).sort(), ['check-parts.csv', 'columns.json', 'mes.csv']);

  rmSync(parts);
  const result = run(paths, output, ...signoff);
  assert.equal(result.status, 0, result.stderr);
  assert.match(readFileSync(parts, 'utf8'), /^\uFEFFPart ID,Line,Shift,Error,Vision,Readings \(reference \/ A \/ B in µm\)\r\n/);
});

test('a smaller false-positive target changes the crossing and leaves quality counts intact', t => {
  const paths = files(t);
  const output = join(paths.directory, 'lower-alpha.md');
  const result = run(paths, output, ...signoff, '--alpha', '0.001');
  assert.equal(result.status, 0, result.stderr);
  const report = readFileSync(output, 'utf8');
  // Even 8 unanimous disagreements cost 2/256, above the first two looks' budget.
  // There are only 10 disagreements, so the final look at 12 was not reached.
  assert.doesNotMatch(result.stdout, /First crossing/);
  assert.ok(report.includes('| Full file |  | 2 / 6 | 5 / 6 | 2 / 7 | 5 / 7 |'));
});

test('the same MES mapping produces the standard time-ordered paired CSV', t => {
  const paths = files(t);
  const output = join(paths.directory, 'pairs.csv');
  const result = run(paths, output);
  assert.equal(result.status, 0, result.stderr);
  const csv = readFileSync(output, 'utf8');
  assert.match(csv, /^\uFEFF?case_id,a,b\r?\n/);
  assert.deepEqual(parsePairsCsv(csv), [
    [1, 0, 'P-01'], [1, 0, 'P-02'], [1, 0, 'P-03'], [1, 0, 'P-04'],
    [1, 0, 'P-05'], [1, 0, 'P-06'], [1, 0, 'P-07'], [1, 0, ' 0008, part|<X> '],
    [0, 1, 'P-09'], [0, 1, 'P-10'], [0, 0, 'P-11'], [0, 0, 'P-12'], [1, 1, 'P-13'],
  ]);
});

test('the inspection template can also be used for a grouped report without a mapping', t => {
  const paths = files(t, [
    'qa_completed_utc,serial_no,line,shift,lot,sku,metrology_burr_um,vision_v27_burr_um,vision_v28_burr_um',
    '2026-12-01,T-01,Press-01,Day,LOT-01,ITEM-1,80,80,79',
  ].join('\n'));
  const output = join(paths.directory, 'template.md');
  const result = run({ input: paths.input }, output, '--grouped', '--rule', 'fixed', '--horizon', '2', '--stride', '1',
    '--a-name', 'Vision v2.8', '--b-name', 'Vision v2.7');
  assert.equal(result.status, 0, result.stderr);
  const report = readFileSync(output, 'utf8');
  assert.match(report, /Final look not reached\./);
  assert.ok(report.includes('| Press-01 | Day | 1 / 1 | 0 / 1 | 0 / 0 | 0 / 0 |'));
  assert.ok(report.includes('| T-01 | Press-01 | Day | LOT-01 | ITEM-1 | Missed reject | A | 80 / 79 / 80 |'));
  assert.doesNotMatch(report, /Column mapping/);
});

test('signoff errors point to the source location and leave no output', t => {
  for (const [name, header, row, mapping, diagnostic] of [
    ['blank shift', headers, rows[1].replace(',Night,', ',,'), columns, /Line 3, column 4 \(shift\).*shift/i],
    ['unknown mapped header', headers, rows[1], { ...columns, line: 'Station' }, /Line 1, column \d+.*missing required header.*Add the "Station" column or update/i],
    ['duplicate mapped header', `${headers},equipment_id`, `${rows[1]},Press-07`, columns, /Line 1, column 10 \(equipment_id\).*duplicate/i],
    ['invalid mapped measurement', headers, rows[0].replace('1,250.5', '12,50.5'), columns, /Line 3, column 7 \(metrology_burr_um\).*quote/i],
  ]) {
    const paths = files(t, [header, '', row].join('\n'), mapping);
    const output = join(paths.directory, 'signoff.md');
    const result = run(paths, output, ...signoff);
    assert.equal(result.status, 1, name);
    assert.equal(result.stdout, '', name);
    assert.match(result.stderr, /mes\.csv/, name);
    assert.match(result.stderr, diagnostic, name);
    assert.equal(existsSync(output), false, name);
  }
});

test('a MES mapping cannot reuse one measurement column for both versions', t => {
  const paths = files(t, inspections, { ...columns, a: ' Cam 3 3 Burr UM ' });
  const output = join(paths.directory, 'pairs.csv');
  const result = run(paths, output);
  assert.equal(result.status, 1, result.stdout);
  assert.match(result.stderr, /columns\.json.*used more than once.*different column/i);
  assert.equal(existsSync(output), false);
});

test('grouped reports reject partial plans, invalid labels and conflicting output modes', t => {
  const paths = files(t);
  const output = join(paths.directory, 'signoff.csv');
  for (const [flags, diagnostic] of [
    [['--grouped', '--horizon', '12', ...signoff.slice(-4)], /needs --rule/],
    [['--grouped', '--alpha', '0.01'], /needs --rule/],
    [signoff.slice(0, -2), /--b-name requires a nonblank version name/],
    [['--grouped', '--rule', 'spending', ...signoff.slice(-4)], /needs --horizon and --stride/],
    [['--grouped', '--a-name', ' '], /--a-name requires a nonblank version name/],
    [['--errors'], /Use --grouped instead of --errors/],
  ]) {
    const result = run(paths, output, ...flags);
    assert.equal(result.status, 1, result.stdout);
    assert.match(result.stderr, diagnostic);
    assert.equal(existsSync(output), false);
  }
});
