import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, linkSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { parsePairsCsv } from '../docs/engine.mjs';

const script = fileURLToPath(new URL('../scripts/vision-pairs.mjs', import.meta.url));
const headers = ' QA Completed UTC ,Serial_No,Line,Shift,SKU,Metrology_burr_UM,vision_v27_burr_um," VISION V28 BURR UM "';
const rows = [
  '2026-12-01T09:30:00.000002Z,LATER,A,Day,STAMP-01,70,70,85',
  '12/1/2026 8:30:00," A,001 ",A,Day,STAMP-02,80,80,79.5',
  '2026-12-01T09:30:00.000001Z,EARLIER,A,Day,STAMP-01,"1,250.5",95,95',
  '2026-12-01T00:30:00-08:00,TIE,B,Night,STAMP-03,70,80,70',
  '2026-12-01,CLEAR,B,Night,STAMP-03,50,50,50',
];

function files(t, content) {
  const dir = mkdtempSync(join(tmpdir(), 'crosslook-vision-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const input = join(dir, 'raw-vision.csv');
  const output = join(dir, 'result.csv');
  writeFileSync(input, content);
  return { input, output };
}

function run({ input, output }, ...flags) {
  return spawnSync(process.execPath, [script, input, '--threshold-um', '80', '--output', output, ...flags], { encoding: 'utf8' });
}

test('vision conversion orders cases by real time and scores at the inclusive reject threshold', t => {
  const paths = files(t, `\uFEFF\r\n${headers}\r\n\r\n${rows.join('\r\n')}\r\n`);
  const result = run(paths);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /^Scored 5 parts at a reject threshold of 80 µm\.\nWrote /);
  const csv = readFileSync(paths.output, 'utf8');
  assert.match(csv, /^\uFEFF?case_id,a,b\r?\n/);
  // CLEAR passes all three. At 80 µm, v2.7 catches the reject but v2.8 misses it.
  // TIE has the same UTC time as A,001 and follows it in the input. v2.7 alone falsely rejects it.
  // Both systems correctly reject EARLIER. v2.8 alone falsely rejects LATER one microsecond later.
  assert.deepEqual(parsePairsCsv(csv), [
    [1, 1, 'CLEAR'], [0, 1, ' A,001 '], [1, 0, 'TIE'], [1, 1, 'EARLIER'], [0, 1, 'LATER'],
  ]);
});

test('quality CSV gives separate reject and pass denominators and lists the original part keys', t => {
  const paths = files(t, [headers, ...rows].join('\n'));
  const result = run(paths, '--errors');
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /v2\.8 missed 1 of 2 rejects and falsely rejected 1 of 3 passes/);
  assert.match(result.stdout, /v2\.7 missed 0 of 2 rejects and falsely rejected 1 of 3 passes/);
  const lines = readFileSync(paths.output, 'utf8').replace(/^\uFEFF/, '').trimEnd().split(/\r?\n/);
  assert.match(lines[0], /Part ID,Line,Shift,SKU,QA completed \(UTC\),Metrology \(µm\),Vision result \(µm\)$/);
  assert.deepEqual(lines.slice(1, 5).map(line => line.split(',').slice(0, 6)), [
    ['Summary', 'v2.8', 'Missed reject', '1', '2', '80'],
    ['Summary', 'v2.8', 'False reject', '1', '3', '80'],
    ['Summary', 'v2.7', 'Missed reject', '0', '2', '80'],
    ['Summary', 'v2.7', 'False reject', '1', '3', '80'],
  ]);
  assert.deepEqual(lines.slice(5), [
    'Part,v2.8,Missed reject,,,80," A,001 ",A,Day,STAMP-02,2026-12-01T08:30:00Z,80,79.5',
    'Part,v2.8,False reject,,,80,LATER,A,Day,STAMP-01,2026-12-01T09:30:00.000002Z,70,85',
    'Part,v2.7,False reject,,,80,TIE,B,Night,STAMP-03,2026-12-01T08:30:00Z,70,80',
  ]);
});

test('quality Markdown shows a readable summary and escapes part IDs for the detail table', t => {
  const paths = files(t, [headers, ...rows].join('\n').replace(' A,001 ', 'A|00<1>'));
  paths.output = join(dirname(paths.output), 'quality.md');
  const result = run(paths, '--errors');
  assert.equal(result.status, 0, result.stderr);
  const report = readFileSync(paths.output, 'utf8');
  assert.match(report, /Reject at or above 80 µm\./);
  assert.match(report, /\| v2\.8 \| Missed reject \| 1 \| 2 \|/);
  assert.match(report, /\| A&#124;00&lt;1&gt; \| A \| Day \| STAMP-02 \| 2026-12-01T08:30:00Z \| 80 \| 79\.5 \|/);
});

test('vision conversion locates invalid data and keeps the output untouched', t => {
  const invalid = [
    [headers, rows[0].replace('12-01', '02-30'), /Line 3, column 1 \(qa_completed_utc\).*Use .* YYYY-MM-DD/i],
    [headers, rows[2].replace('1,250.5', '12,50.5'), /Line 3, column 6 \(metrology_burr_um\).*Quote numbers/i],
    [headers, rows[1].replace('" A,001 "', '" "'), /Line 3, column 2 \(serial_no\).*Enter the original part ID/i],
    [headers, `${rows[0]}\n${rows[0]}`, /Line 4, column 2 \(serial_no\).*first seen on line 3/i],
    [headers.replace('Serial_No', 'Part'), rows[0], /Line 1, column 9.*Add the serial_no column/i],
    [headers, rows[0].slice(0, -3), /Line 3, column 8 \(vision_v28_burr_um\).*Add the .* value/i],
  ];
  for (const [header, data, error] of invalid) {
    const paths = files(t, `${header}\n\n${data}\n`);
    const result = run(paths);
    assert.equal(result.status, 1, result.stderr);
    assert.match(result.stderr, /raw-vision\.csv/);
    assert.match(result.stderr, error);
    assert.equal(existsSync(paths.output), false);
  }
});

test('measurements below the threshold stay below it without rounding the classification', t => {
  const paths = files(t, `${headers}\n2026-12-01,NEAR,A,Day,STAMP-01,79.99999999999999999,80,79.99999999999999999\n`);
  const result = run(paths);
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(parsePairsCsv(readFileSync(paths.output, 'utf8')), [[1, 0, 'NEAR']]);
});

test('an output path that names the input cannot overwrite the measurements', t => {
  const original = [headers, ...rows].join('\n');
  const paths = files(t, original);
  linkSync(paths.input, paths.output);
  const result = run(paths);
  assert.equal(result.status, 1, result.stderr);
  assert.match(result.stderr, /already exists.*Choose a new output file/);
  assert.equal(readFileSync(paths.input, 'utf8'), original);
});

test('vision conversion leaves an existing output intact on a repeat invocation', t => {
  const paths = files(t, [headers, ...rows].join('\n'));
  writeFileSync(paths.output, 'Keep this report.');
  const result = run(paths);
  assert.equal(result.status, 1, result.stderr);
  assert.match(result.stderr, /already exists.*Choose a new output file/);
  assert.equal(readFileSync(paths.output, 'utf8'), 'Keep this report.');
});
