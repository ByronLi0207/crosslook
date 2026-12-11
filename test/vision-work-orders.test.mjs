import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const script = fileURLToPath(new URL('../scripts/vision-pairs.mjs', import.meta.url));
const mesHeader = ' Production DATE ,Part_Serial,Press_ID,Production_Shift,Work_Order_Lot,CMM_Burr_um,Trial_Burr_um,Current_Burr_um';
const columns = {
  production_date: 'Production_Date', part: 'Part_Serial', line: 'Press_ID',
  shift: 'Production_Shift', lot: 'Work_Order_Lot', reference: 'CMM_Burr_um',
  a: 'Trial_Burr_um', b: 'Current_Burr_um',
};
const limits = [
  '--grouped', '--a-name', 'FW-3.9.1', '--b-name', 'FW-3.6.7',
  '--max-missed-reject-pct', '5', '--max-false-reject-pct', '2', '--min-reference-parts', '1',
];
const orderHeader = 'Production_Date,Press_ID,Production_Shift,Work_Order_Lot';
const reportHeader = 'Production date,Line,Shift,Work order,Finding';
const inputFiles = ['columns.json', 'mes.csv', 'orders.csv'];

function workspace(t) {
  const dir = mkdtempSync(join(tmpdir(), 'crosslook-orders-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function run(input, mapping, orders, output, options = limits) {
  return spawnSync(process.execPath, [
    script, input, '--mapping', mapping, '--work-orders', orders,
    '--threshold-um', '80', '--output', output, ...options,
  ], { encoding: 'utf8', env: { ...process.env, LC_ALL: 'C' } });
}

function fixtures(dir, mes, orders, mapping = columns) {
  const input = join(dir, inputFiles[1]);
  const mappingPath = join(dir, inputFiles[0]);
  const plan = join(dir, inputFiles[2]);
  writeFileSync(input, mes);
  writeFileSync(mappingPath, JSON.stringify(mapping));
  writeFileSync(plan, orders);
  return (output, options) => run(input, mappingPath, plan, join(dir, output), options);
}

function assertDestination(result, path) {
  assert.equal(result.status, 0, result.stderr);
  const destinations = result.stdout.trimEnd().split(/\r?\n/).slice(1);
  assert.deepEqual(destinations.map(value => value.replaceAll('\\', '/')), [`Wrote ${path.replaceAll('\\', '/')}`]);
}

function readReportCsv(path) {
  const csv = readFileSync(path, 'utf8');
  assert.equal(csv.charCodeAt(0), 0xFEFF);
  assert.ok(csv.endsWith('\r\n'));
  return csv.slice(1, -2).split('\r\n');
}

test('weekly work orders hold the release even when the aggregate line and shift checks pass', t => {
  const dir = workspace(t);
  const example = name => fileURLToPath(new URL(`../examples/vision-weekly-${name}`, import.meta.url));
  const path = join(dir, 'weekly.md');
  const result = run(example('mes.csv'), example('columns.json'), example('orders.csv'), path,
    [...limits.slice(0, -1), '30']);

  assertDestination(result, path);
  // The plan has 3 days × 2 presses × 2 shifts, with 72 parts per order.
  // One order is absent, so the hand count is 11 × 72 received of 12 × 72 planned.
  assert.match(result.stdout, /^Hold for review: 1 work order needs review\./);
  assert.match(result.stdout, /Received 11 of 12 planned work orders\. Matched 792 of 864 planned parts\./);
  assert.match(result.stdout, /A missed 7 of 198 rejects and falsely rejected 11 of 594 passes\. B missed 22 of 198 rejects and falsely rejected 77 of 594 passes\./);
  assert.match(result.stdout, /Planned quantity column: "Planned_Quantity"\./);
  const report = readFileSync(path, 'utf8');
  assert.match(report, /\| 12\/8\/2026 \| P22 \| Night \| SB-08-P22-N \| Missing work order \| 72 \| 0 \|/);
  assert.ok(report.includes('| Planned quantity column | Planned\\_Quantity |'));
  assert.equal(report.match(/\| Within limits \|/g)?.length, 4);
  for (const setting of ['vision-weekly-mes.csv', 'vision-weekly-orders.csv', '80 µm', 'FW-3.9.1', 'FW-3.6.7']) {
    assert.ok(report.includes(setting), setting);
  }
  assert.deepEqual(readdirSync(dir), ['weekly.md']);
});

test('CSV records short, excess, missing, and unplanned receipts under their original keys', t => {
  const dir = workspace(t);
  const mes = [
    `${mesHeader},QA_Completed_UTC`,
    '2026/12/7,0001,P22,Night,"0007,A",80.2,79.8,80.4,2026-12-08T04:30:00Z',
    '2026-12-08,0002,P22,Night,"0007,A",72,72,72,2026-12-09T04:00:00Z',
    '',
    '12/8/2026,0003,P22,Night,"0007,A",82,82,82,2026-12-09T04:01:00Z',
    '2026/12/9,0004,P22,"night ",0009,82,82,82,2026-12-10T04:00:00Z',
    '2026-12-07,0005,P11,Day,0010,"1,250.5",1251,1251,2026-12-07T11:00:00Z',
    '2026-12-07,0006,P11,Day,0010,75,75,75,2026-12-07T11:01:00Z',
  ];
  const plan = [
    ' production date , LINE , shift , Work order , Planned parts ',
    '12/7/2026,P22,Night,"0007,A",2',
    '12/8/2026,P22,Night,"0007,A",1',
    '2026/12/9,P22,Night,0009,',
    '',
    '12/7/2026,P11,Day,0010,"1,250"',
  ];
  const invoke = fixtures(dir, `\uFEFF\r\n${mes.join('\r\n')}\r\n`,
    `\uFEFF\r\n${plan.join('\r\n')}\r\n`, { ...columns, time: 'QA_Completed_UTC' });
  const path = join(dir, 'weekly.csv');
  const result = invoke('weekly.csv');
  assertDestination(result, path);
  assert.match(result.stdout, /^Hold for review:/);
  assert.match(result.stdout, /Received 3 of 4 planned work orders\./);
  // The extra part on December 8 cannot fill December 7's shortage.
  assert.match(result.stdout, /Matched 4 of 1253 planned parts across 3 of 4 work orders with quantities\./);
  const rows = readReportCsv(path);
  const header = rows.indexOf(`${reportHeader},Planned parts,Received parts`);
  assert.equal(rows[header - 1], 'Work orders to review');
  const end = rows.indexOf('', header + 1);
  const findings = rows.slice(header + 1, end === -1 ? undefined : end);
  assert.deepEqual(findings.sort(), [
    '12/7/2026,P22,Night,"0007,A",Short receipt,2,1',
    '12/8/2026,P22,Night,"0007,A",Above planned quantity,1,2',
    '2026/12/9,P22,Night,0009,Missing work order,,0',
    '12/7/2026,P11,Day,0010,Short receipt,1250,2',
    '2026/12/9,P22,"night ",0009,Unplanned work order,,1',
  ].sort());
  assert.ok(rows.some(row => row.includes('0001') && row.includes('2026/12/7') && row.includes('"0007,A"') && row.includes('Missed reject')));
  assert.deepEqual(readdirSync(dir).sort(), [...inputFiles, 'weekly.csv'].sort());
});

test('work order quantity aliases apply planned counts and identify the selected header', t => {
  const dir = workspace(t);
  const mes = [mesHeader,
    '2026-12-08,0001,P22,Night,0007,82,82,82',
    '2026-12-08,0002,P22,Night,0007,72,72,72',
  ].join('\n');
  for (const header of ['Planned parts', 'Qty', 'Quantity', 'qty_ordered']) {
    const plan = `\uFEFF${orderHeader},${header}\r\n12/8/2026,P22,Night,0007,3\r\n`;
    const output = `${header}.csv`;
    const result = fixtures(dir, mes, plan)(output);
    const path = join(dir, output);
    assertDestination(result, path);
    const decision = result.stdout.split(/\r?\n/)[0];
    assert.match(decision, /^Hold for review: 1 work order needs review\./, `${header}: ${decision}`);
    assert.match(decision, /Matched 2 of 3 planned parts\./);
    assert.ok(decision.endsWith(`Planned quantity column: "${header}".`), decision);
    const rows = readReportCsv(path);
    assert.ok(rows.includes(`Planned quantity column,${header}`));
    assert.ok(rows.includes('12/8/2026,P22,Night,0007,Short receipt,3,2'));
  }
});

test('Planned_Quantity takes precedence over work order quantity aliases', t => {
  const dir = workspace(t);
  const mes = [mesHeader,
    '2026-12-08,0001,P22,Night,0007,82,82,82',
    '2026-12-08,0002,P22,Night,0008,72,72,72',
    '2026-12-08,0003,P22,Night,0009,72,72,72',
  ].join('\n');
  const plan = [
    `\uFEFF${orderHeader},Quantity,planned_quantity,Qty`,
    '12/8/2026,P22,Night,0007,12.5,2,14',
    '12/8/2026,P22,Night,0008,7,1,14',
    '12/8/2026,P22,Night,0009,7,,14',
  ].join('\r\n');
  const path = join(dir, 'weekly.csv');
  const result = fixtures(dir, mes, plan)('weekly.csv');
  assertDestination(result, path);
  assert.match(result.stdout, /^Hold for review: 1 work order needs review\./);
  assert.match(result.stdout, /Matched 2 of 3 planned parts across 2 of 3 work orders with quantities\./);
  assert.match(result.stdout, /Planned quantity column: "planned_quantity"\./);
  assert.ok(readReportCsv(path).includes('12/8/2026,P22,Night,0007,Short receipt,2,1'));
});

test('ambiguous work order quantity headers name both columns', t => {
  const dir = workspace(t);
  const mes = `${mesHeader}\n2026-12-08,0001,P22,Night,0007,82,82,82\n`;
  for (const [headings, correction] of [
    ['Qty,Quantity', /column 6 \("Quantity"\): .*column 5 \("Qty"\).*Rename the planned count column to Planned_Quantity/],
    ['Planned_Quantity,planned_quantity', /column 6 \("planned_quantity"\): .*column 5 \("Planned_Quantity"\).*Keep one "Planned_Quantity" column/],
  ]) {
    const plan = `${orderHeader},${headings}\n12/8/2026,P22,Night,0007,1,2\n`;
    const result = fixtures(dir, mes, plan)('weekly.csv');
    assert.equal(result.status, 1);
    assert.equal(result.stdout, '');
    assert.match(result.stderr, /orders\.csv": Line 1/);
    assert.match(result.stderr, correction);
    assert.deepEqual(readdirSync(dir).sort(), inputFiles);
  }
});

test('invalid quantity in an alias explains how to keep an unrelated column', t => {
  const dir = workspace(t);
  const mes = `${mesHeader}\n2026-12-08,0001,P22,Night,0007,82,82,82\n`;
  const plan = `${orderHeader},Quantity\n12/8/2026,P22,Night,0007,12.5\n`;
  const result = fixtures(dir, mes, plan)('weekly.csv');
  assert.equal(result.status, 1);
  assert.equal(result.stdout, '');
  assert.match(result.stderr, /orders\.csv": Line 2, column 5.*positive whole number/);
  assert.match(result.stderr, /If "Quantity" is unrelated to the plan, rename that header or add a Planned_Quantity column\./);
  assert.deepEqual(readdirSync(dir).sort(), inputFiles);
});

test('an order with no planned quantity is matched by presence, and missing orders still hold the release', t => {
  const dir = workspace(t);
  const mes = [mesHeader,
    '2026-12-08,0001,P22,Night,0007,82,82,82',
    '2026-12-08,0002,P22,Night,0007,72,72,72',
  ].join('\n');
  const plan = [orderHeader, '12/8/2026,P22,Night,0007'].join('\n');
  const unmatched = fixtures(dir, mes, `${plan}\n12/9/2026,P22,Night,0007\n`);
  const csv = join(dir, 'missing.csv');
  const missing = unmatched('missing.csv');
  assertDestination(missing, csv);
  assert.match(missing.stdout, /^Hold for review: 1 work order needs review\./);
  const rows = readReportCsv(csv);
  assert.ok(rows.includes(`${reportHeader},Received parts`));
  assert.ok(rows.includes('12/9/2026,P22,Night,0007,Missing work order,0'));
  assert.ok(!rows.includes(`${reportHeader},Planned parts,Received parts`));
  assert.doesNotMatch(missing.stdout, /of \d+ planned parts/);
  assert.doesNotMatch(missing.stdout, /Planned quantity column/);

  const matched = fixtures(dir, mes, plan);
  const clear = matched('clear.md');
  const path = join(dir, 'clear.md');
  assertDestination(clear, path);
  assert.match(clear.stdout, /^Within limits:/);
  assert.match(clear.stdout, /Received 1 of 1 planned work orders\./);
  assert.match(readFileSync(path, 'utf8'), /No work orders to review\./);

  const cameraMiss = fixtures(dir, mes.replace('82,82,82', '82,78,82'), plan);
  const held = cameraMiss('limit.md');
  assertDestination(held, join(dir, 'limit.md'));
  assert.match(held.stdout, /^Hold for review:/);
  assert.match(readFileSync(join(dir, 'limit.md'), 'utf8'), /Missed reject limit exceeded/);
});

test('a header-only MES export reports zero receipts for every planned order', t => {
  const dir = workspace(t);
  const invoke = fixtures(dir, `${mesHeader}\n`, `${orderHeader},Planned_Quantity\n12/8/2026,P22,Night,0007,2\n`);
  const result = invoke('weekly.csv');
  const path = join(dir, 'weekly.csv');
  assertDestination(result, path);
  assert.match(result.stdout, /Received 0 of 1 planned work orders\. Matched 0 of 2 planned parts\./);
  assert.ok(readReportCsv(path).includes('12/8/2026,P22,Night,0007,Missing work order,2,0'));
});

test('invalid plan files report their physical row, column, and a correction', t => {
  const dir = workspace(t);
  const mes = `${mesHeader}\n2026-12-08,0001,P22,Night,0007,82,82,82\n`;
  const plan = `\uFEFF${orderHeader},Planned_Quantity\r\n\r\n`;
  const valid = '12/8/2026,P22,Night,0007,1';
  for (const [rows, error] of [
    ['2026-02-30,P22,Night,0007,1', /Line 3, column 1.*YYYY-MM-DD/i],
    ['2026-12-08T00:00:00Z,P22,Night,0007,1', /Line 3, column 1.*YYYY-MM-DD/i],
    ['12/8/2026,P22,Night,,1', /Line 3, column 4.*(?:enter|fill|add)/i],
    ['12/8/2026,P22,Night,0007,"12,50"', /Line 3, column 5.*(?:integer|whole number)/i],
    ['12/8/2026,P22,Night,0007,0', /Line 3, column 5.*(?:positive|at least 1)/i],
    ['12/8/2026,P22,Night,0007,9007199254740992', /Line 3, column 5.*(?:integer|whole number)/i],
    [`${valid}\r\n2026-12-08,P22,Night,0007,1`, /Line 4, column 4.*duplicate.*(?:line 3|keep)/i],
  ]) {
    const invoke = fixtures(dir, mes, `${plan}${rows}\r\n`);
    const result = invoke('weekly.csv');
    assert.equal(result.status, 1, result.stderr);
    assert.equal(result.stdout, '');
    assert.match(result.stderr, /orders\.csv/);
    assert.match(result.stderr, error);
    assert.deepEqual(readdirSync(dir).sort(), inputFiles);
  }
});

test('invalid MES keys and conflicting handoff options are rejected without an output', t => {
  const dir = workspace(t);
  const plan = `${orderHeader}\n12/8/2026,P22,Night,0007\n`;
  for (const [part, error] of [
    ['2026-12-32,0001,P22,Night,0007,82,82,82', /Line 3, column 1.*YYYY-MM-DD/i],
    ['2026-12-08,0001,P22,Night,,82,82,82', /Line 3, column 5.*(?:enter|fill|add)/i],
  ]) {
    const invoke = fixtures(dir, `${mesHeader}\n\n${part}\n`, plan);
    const result = invoke('weekly.csv');
    assert.equal(result.status, 1, result.stderr);
    assert.equal(result.stdout, '');
    assert.match(result.stderr, /mes\.csv/);
    assert.match(result.stderr, error);
  }

  const invoke = fixtures(dir, `${mesHeader}\n2026-12-08,0001,P22,Night,0007,82,82,82\n`, plan);
  for (const options of [['--split-csv'], ['--scheduled-shifts', join(dir, 'orders.csv')]]) {
    const result = invoke('weekly.csv', [...limits, ...options]);
    assert.equal(result.status, 1, result.stderr);
    assert.equal(result.stdout, '');
    assert.ok(result.stderr.includes('--work-orders') && result.stderr.includes(options[0]), result.stderr);
  }
  assert.deepEqual(readdirSync(dir).sort(), inputFiles);
});
