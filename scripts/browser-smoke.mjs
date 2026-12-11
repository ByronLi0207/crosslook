import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium, firefox, webkit } from 'playwright';

const script = name => fileURLToPath(new URL('./' + name, import.meta.url));
const browsers = new Map(Object.entries({ chromium, firefox, webkit }));
const browserName = process.env.CROSSLOOK_BROWSER || 'chromium';
const browserType = browsers.get(browserName);
assert.ok(browserType, 'CROSSLOOK_BROWSER must be chromium, firefox, or webkit.');

const child = spawn(process.execPath, [script('serve.mjs')], {
  env: { ...process.env, PORT: '0' },
  stdio: ['ignore', 'pipe', 'inherit'],
});

function waitForServer() {
  return new Promise((resolve, reject) => {
    let output = '';
    const timer = setTimeout(() => reject(new Error('Preview server did not start.')), 5000);
    child.once('error', error => {
      clearTimeout(timer);
      reject(error);
    });
    child.once('exit', code => {
      clearTimeout(timer);
      reject(new Error(`Preview server exited before startup with status ${code}.`));
    });
    child.stdout.on('data', chunk => {
      output += chunk;
      const origin = output.match(/http:\/\/127\.0\.0\.1:\d+\//)?.[0];
      if (origin) {
        clearTimeout(timer);
        resolve(origin);
      }
    });
  });
}

async function runGroup(browser, origin, check, options) {
  const page = await browser.newPage({ viewport: { width: 1440, height: 1030 }, ...options });
  page.setDefaultTimeout(5000);
  const issues = [];
  page.on('pageerror', error => issues.push(error.message));
  page.on('request', request => {
    if (!request.url().startsWith(origin) && !request.url().startsWith('blob:')) {
      issues.push('Off-origin request: ' + request.url());
    }
  });
  page.on('response', response => {
    if (response.status() >= 400) issues.push('Failed response: ' + response.url());
  });

  try {
    const landing = await page.goto(new URL('crosslook/', origin).href);
    assert.equal(landing.status(), 200);
    await page.locator('[data-metric="naive"]').filter({ hasText: '22.73%' }).waitFor();
    await check(page, origin);
    assert.deepEqual(issues, []);
  } finally {
    await page.close();
  }
}

async function checkChartAndKeyboard(page) {
  assert.equal(await page.locator('[data-metric="naive"]').innerText(), '22.73%');
  assert.equal(await page.locator('[data-metric="fixed"]').innerText(), '3.52%');
  assert.equal(await page.locator('.metric[data-policy="naive"] .metric-label').innerText(), 'Repeated peeking');
  const horizonWarning = page.locator('[data-metric-ceiling="naive"]');
  assert.equal(await horizonWarning.innerText(), 'Above target');
  assert.equal(await page.locator('[data-metric-ceiling="fixed"]').isVisible(), false);
  assert.ok(await page.locator('#risk-chart').evaluate(canvas => {
    const pixels = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height).data;
    return pixels.some(value => value > 0);
  }), 'The chart canvas must be painted.');
  assert.match(await page.locator('#crossing-cards [data-policy="naive"]').innerText(), /Discordance 6 \(data pair 8\)/);
  await page.getByLabel(/target false-positive rate.*percent/i).waitFor();
  await page.getByLabel(/alternative A win rate.*percent/i).waitFor();

  const comparison = page.getByRole('table', { name: /^Cumulative probabilities at selected look/ });
  const caveat = comparison.getByRole('columnheader', { name: /Alternative power/ })
    .getByText('Rules can have different attained false-positive rates.');
  const lookWarning = comparison.locator('[data-look-ceiling="naive"]');
  assert.ok(await caveat.isVisible());
  assert.equal(await lookWarning.innerText(), 'Above target');
  assert.match(await page.locator('#chart-summary').textContent(), /Repeated peeking.*above target/i);
  await page.locator('label[for="view-alt"]').click();
  await page.locator('#chart-description').filter({ hasText: /rejection in either direction/i }).waitFor();
  assert.ok(await caveat.isVisible());
  assert.ok(await lookWarning.isVisible());
  assert.equal(await comparison.locator('[data-look-risk="naive"]').innerText(), '22.73%');
  assert.equal(await comparison.locator('[data-look-power="naive"]').innerText(), '66.96%');
  assert.equal(await comparison.locator('[data-look-cutoff="fixed"]').innerText(), '\u2264 39 or \u2265 61');
  const slider = page.getByRole('slider', { name: 'Inspect look' });
  await slider.press('ArrowLeft');
  assert.equal(await slider.getAttribute('aria-valuetext'), '99 discordant pairs');
  assert.equal(await comparison.locator('[data-look-cutoff="fixed"]').innerText(), 'No rejection boundary');
  assert.match(await page.locator('#metrics-title').innerText(), /through 100 discordant pairs/);
  const jump = page.getByRole('spinbutton', { name: 'Jump to scheduled look (discordant pairs)' });
  assert.equal(await jump.count(), 1, 'The chart needs a numeric scheduled-look control.');
  await jump.fill('6');
  await jump.press('Enter');
  assert.equal(await slider.getAttribute('aria-valuetext'), '6 discordant pairs');
  assert.equal(await comparison.locator('[data-look-power="naive"]').innerText(), '5.08%');
  assert.equal(await comparison.locator('[data-look-power-a="naive"]').innerText(), '4.67%');
  assert.equal(await comparison.locator('[data-look-power-b="naive"]').innerText(), '0.41%');
  assert.equal(await lookWarning.isVisible(), false);
  assert.ok(await horizonWarning.isVisible());
  await page.locator('label[for="view-null"]').click();
  const nullOption = page.getByRole('radio', { name: 'Null' });
  assert.ok(await nullOption.isChecked());
  const alternativeOption = page.getByRole('radio', { name: 'Alternative' });
  await alternativeOption.focus();
  await alternativeOption.press('Space');
  assert.ok(await alternativeOption.isChecked());
  await nullOption.focus();
  await nullOption.press('Space');
  assert.ok(await nullOption.isChecked());
}

async function checkCsvImport(page) {
  await checkCrossingExample(page);
  const file = page.locator('#csv-input');
  const [chooser] = await Promise.all([
    page.waitForEvent('filechooser'),
    page.getByRole('button', { name: 'Choose CSV file' }).click(),
  ]);
  await chooser.setFiles({
    name: 'early.csv', mimeType: 'text/csv',
    buffer: Buffer.from('a,b\n1,1\n' + '1,0\n'.repeat(6)),
  });
  await page.getByText('Loaded: early.csv', { exact: true }).waitFor();
  assert.match(await page.locator('#replay-schedule').innerText(), /6 of 100/);
  assert.match(await page.locator('#replay-summary').innerText(), /6 of 100/);
  assert.match(await page.locator('#crossing-cards [data-policy="fixed"]').innerText(), /Final look not reached/);
  assert.match(await page.locator('#crossing-cards [data-policy="spending"]').innerText(), /No rejection yet/);
  await file.setInputFiles({
    name: 'invalid.csv', mimeType: 'text/csv',
    buffer: Buffer.from('a,b\n1,0\nunknown,0\n'),
  });
  await page.locator('#replay-error').filter({ hasText: /Line 3, column 1 \(a\).*0 or 1/ }).waitFor();
  assert.match(await page.locator('#source-label').innerText(), /early\.csv/);

  const csv = await downloadDesign(page);
  const cliAudit = execFileSync(process.execPath, [script('demo.mjs'), '--csv']);
  assert.deepEqual(csv, cliAudit, 'Browser export must match CLI bytes after importing pairs.');

  await file.setInputFiles({
    name: 'spreadsheet.csv', mimeType: 'text/csv',
    buffer: Buffer.from('\uFEFF\r\n sample_id , " v1_correct " , source , v2_correct \r\n'
      + '0001,TRUE,"team,\r\n\r\ninternal",FALSE\r\n\r\n0002,yes,,pass\r\n0003,fail,notes,TrUe\r\n'),
  });
  await page.getByText('Loaded: spreadsheet.csv', { exact: true }).waitFor();
  assert.equal(await page.locator('#replay-error').isVisible(), false);
  assert.equal(await page.locator('#input-columns').innerText(),
    'Input columns: A = "v1_correct", B = "v2_correct", case ID = "sample_id".');
  const replay = await downloadReplay(page);
  const firstLooks = replay.toString('utf8').split('\n').slice(1, 3);
  assert.deepEqual(firstLooks.map(row => row.split(',').slice(5, 9)), [
    ['1', 'true', '1', '1'], ['2', 'true', '3', '1'],
  ]);

  await file.setInputFiles({
    name: 'missing-outcome.csv', mimeType: 'text/csv',
    buffer: Buffer.from('\uFEFF A , " B " \r\n1,0\r\n\r\n1,\r\n'),
  });
  await page.locator('#replay-error').filter({ hasText: /Line 4, column 2 \(B\).*0 or 1/ }).waitFor();
  assert.match(await page.locator('#source-label').innerText(), /spreadsheet\.csv/);
  assert.deepEqual(await downloadReplay(page), replay);

  await checkCaseIdImport(page, file);
  await checkSameFileReplay(page, file);
  await checkDuplicateCaseIdImport(page, file);
}

async function checkCaseIdImport(page, file) {
  await file.setInputFiles({
    name: 'paired-cases.csv', mimeType: 'text/csv',
    buffer: Buffer.from('\uFEFF\r\n " CASE ID " , A , B \r\n0001,1,0\r\n\r\n0002,1,1\r\n'
      + '0003,1,0\r\n0004,1,0\r\n0005,1,0\r\n0006,1,0\r\n"QC,1,007",1,0\r\n'),
  });
  await page.getByText('Loaded: paired-cases.csv', { exact: true }).waitFor();
  const card = page.locator('#crossing-cards [data-policy="naive"]');
  assert.match(await card.innerText(), /Discordance 6 \(data pair 7, case ID QC,1,007\)/);
  const replay = await downloadReplay(page);
  const [header, ...rows] = replay.toString('utf8').trimEnd().split('\n');
  assert.match(header, /,first_crossing,case_id$/);
  const naive = look => rows.find(row => row.startsWith(`100,1,0.05,0.6,naive,${look},`));
  assert.match(naive(1), /,false,0001$/);
  assert.match(naive(6), /,true,"QC,1,007"$/);
  assert.match(naive(7), /^100,1,0.05,0.6,naive,7,false,,.*,$/);

  await file.setInputFiles({
    name: 'missing-id.csv', mimeType: 'text/csv',
    buffer: Buffer.from('a,b,case_id\r\n1,0,QC-01\r\n\r\n0,1,\r\n'),
  });
  await page.locator('#replay-error').filter({ hasText: /missing-id\.csv.*Line 4, column 3 \(case_id\)/ }).waitFor();
  assert.equal(await page.locator('#source-label').innerText(), 'Loaded: paired-cases.csv');
  assert.deepEqual(await downloadReplay(page), replay);

  await file.setInputFiles({
    name: 'latin.csv', mimeType: 'text/csv',
    buffer: Buffer.from('case_id,a,b\nX1,1,0\nX2,1,0\nX3,1,0\nX4,1,0\nX5,1,0\nCaf\xe9,1,0\n', 'latin1'),
  });
  await page.locator('#replay-error')
    .filter({ hasText: /latin\.csv: Line 7, character column 4: invalid UTF-8.*save.*UTF-8/i })
    .waitFor();
  assert.equal(await page.locator('#source-label').innerText(), 'Loaded: paired-cases.csv');
  assert.deepEqual(await downloadReplay(page), replay);
}

async function checkDuplicateCaseIdImport(page, file) {
  const source = page.locator('#source-label');
  const columns = page.locator('#input-columns');
  const previousSource = await source.innerText();
  const input = {
    name: 'duplicate-id.csv', mimeType: 'text/csv',
    buffer: Buffer.from('case_id,a,b\nINSP-0007,1,0\n\n' + '"INSP-0007",1,0\n'.repeat(5)),
  };
  const location = /duplicate-id\.csv: Line 4, column 1 \(case_id\): duplicate case ID "INSP-0007".*line 2/i;
  let message;
  page.once('dialog', async dialog => {
    message = dialog.message();
    await dialog.dismiss();
  });
  await file.setInputFiles(input);
  await page.locator('#replay-error').filter({ hasText: location }).waitFor();
  assert.match(message, location);
  assert.match(message, /Each row will count as a separate observation/);
  assert.equal(await source.innerText(), previousSource);

  page.once('dialog', dialog => dialog.accept());
  await file.setInputFiles(input);
  await page.getByText('Loaded: duplicate-id.csv', { exact: true }).waitFor();
  assert.equal(await page.locator('#replay-error').isVisible(), false);
  assert.match(await page.locator('#crossing-cards [data-policy="naive"]').innerText(), /Discordance 6 \(data pair 6, case ID INSP-0007\)/);
  await page.locator('#horizon').fill('7');
  await page.getByRole('button', { name: 'Calculate design' }).click();
  await page.locator('#export-design').filter({ hasText: '7 discordant pairs' }).waitFor();
  assert.equal(await page.locator('#design-error').isVisible(), false);
  assert.equal(await source.innerText(), 'Loaded: duplicate-id.csv');
  const expectedColumns = 'Input columns: A = "a", B = "b", case ID = "case_id".';
  assert.equal(await columns.innerText(), expectedColumns);

  await page.getByRole('button', { name: 'Load crossing example' }).click();
  await source.filter({ hasText: 'Loaded: Crossing example' }).waitFor();
  assert.equal(await columns.isVisible(), false);
  await page.getByRole('button', { name: 'Undo example', exact: true }).click();
  assert.equal(await source.innerText(), 'Loaded: duplicate-id.csv');
  assert.equal(await columns.innerText(), expectedColumns);
}

async function checkPrecision(page) {
  await checkDesignInputBounds(page);
  await checkExactAlpha(page);
  await checkExactCeiling(page);
  await checkDecisionPrecision(page, page.locator('#csv-input'));
  await checkExactEValue(page);
  await checkAlternativeRounding(page);
}

async function checkMobileMethod(page) {
  const design = await page.getByRole('heading', { name: 'Experiment design' }).boundingBox();
  const metrics = await page.locator('#metrics-title').boundingBox();
  assert.ok(design.y < metrics.y, 'The design form must come before the results on mobile.');

  await page.getByText('Scheduled look details', { exact: true }).click();
  const hint = page.getByText('Swipe or scroll sideways to see all columns.');
  assert.ok(await hint.isVisible(), 'The scheduled looks table must explain how to see all columns.');
  const tableRegion = page.getByRole('region', { name: 'Scheduled look results' });
  assert.ok(await tableRegion.evaluate(region => region.scrollWidth > region.clientWidth));

  await checkTargetAnnotation(page);
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
    'The page must fit a 360 px viewport.');
  await page.getByRole('link', { name: 'Calculation details' }).click();
  assert.match(page.url(), /\/crosslook\/method\.html$/);
  await page.getByRole('heading', { name: 'Four rejection rules' }).waitFor();
}

async function checkDesignInputBounds(page) {
  const applied = await page.locator('#export-design').innerText();
  const examples = [
    ['horizon', '100.000000000000000001', /horizon/i],
    ['horizon', '1,00', /whole number from 1 to 1,000/i],
    ['stride', '1.0000000000000000001', /look every/i],
    ['alpha', '0.5', /false-positive target/i],
    ['alpha', '5%', /For 5%, enter 5/i],
    ['alternative', '100.000000000000000001', /alternative/i],
    ['alternative', '-1e-998', /alternative/i],
  ];
  for (const [id, input, error] of examples) {
    const field = page.locator('#' + id);
    const original = await field.inputValue();
    await field.fill(input);
    await page.getByRole('button', { name: 'Calculate design' }).click();
    await page.locator('#design-error').filter({ hasText: error }).waitFor();
    assert.equal(await field.getAttribute('aria-invalid'), 'true');
    assert.equal(await field.getAttribute('aria-describedby'), `${id}-range design-error`);
    assert.ok(await field.evaluate(input => input === document.activeElement));
    assert.equal(await page.locator('#export-design').innerText(), applied);
    await field.fill(original);
    assert.equal(await field.getAttribute('aria-invalid'), null);
    assert.equal(await field.getAttribute('aria-describedby'), `${id}-range`);
  }
}

async function checkExampleReplacement(page, origin) {
  const button = page.getByRole('button', { name: 'Load crossing example' });
  const applied = page.locator('#export-design');
  const alternative = page.getByLabel(/alternative A win rate.*percent/i);
  const source = page.locator('#source-label');
  const previousDesign = await applied.innerText();
  await alternative.fill('55');

  const fixtureUrl = new URL('crosslook/replay-pairs.csv', origin).href;
  await page.route(fixtureUrl, route => route.abort(), { times: 1 });
  await button.click();
  await page.locator('#replay-error').filter({ hasText: 'The crossing example could not be loaded.' }).waitFor();
  assert.equal(await applied.innerText(), previousDesign);
  assert.equal(await alternative.inputValue(), '55');

  await button.click();
  await source.filter({ hasText: 'Loaded: Crossing example' }).waitFor();
  assert.match(await applied.innerText(), /10 discordant pairs, a look stride of 2/);
  assert.equal(await alternative.inputValue(), '60');
  assert.match(await page.locator('#crossing-cards [data-policy="naive"]').innerText(), /First rejection.*Discordance 6 \(data pair 7\)/);
  assert.equal(await page.locator('#replay-error').isVisible(), false);

  await page.getByRole('button', { name: 'Undo example', exact: true }).click();
  assert.equal(await source.innerText(), 'Loaded: Synthetic example');
  assert.equal(await applied.innerText(), previousDesign);
  assert.equal(await alternative.inputValue(), '55');
  assert.ok(await button.evaluate(element => document.activeElement === element));
}

async function checkCrossingNavigation(page) {
  await page.locator('#csv-input').setInputFiles({
    name: 'later-crossings.csv', mimeType: 'text/csv',
    buffer: Buffer.from('a,b\n' + '1,0\n0,1\n'.repeat(10) + '1,0\n'.repeat(80)),
  });
  await page.getByText('Loaded: later-crossings.csv', { exact: true }).waitFor();
  const details = page.locator('#replay-details');
  assert.equal(await details.getAttribute('open'), null);
  for (const [policy, n, aWins, lower, upper, pageRange] of [
    ['naive', 33, 23, 10, 23, '25-36'],
    ['fixed', 100, 90, 39, 61, '97-100'],
    ['spending', 38, 28, 10, 28, '37-48'],
    ['anytime', 39, 29, 10, 29, '37-48'],
  ]) {
    const card = page.locator(`#crossing-cards [data-policy="${policy}"]`);
    assert.match(await card.innerText(), new RegExp(`${aWins} A wins`));
    assert.match(await card.innerText(), new RegExp(`≤ ${lower} or ≥ ${upper}`));
    const link = card.getByRole('link', { name: new RegExp(`look ${n}`, 'i') });
    await link.focus();
    await link.press('Enter');
    const row = page.locator('#replay-rows tr:focus');
    await row.waitFor();
    assert.deepEqual((await row.getByRole('cell').allInnerTexts()).slice(0, 3), [String(n), String(n), String(aWins)]);
    assert.equal(await page.locator('#page-summary').innerText(), `${pageRange} of 100`);
  }
}

async function checkReplayExport(page) {
  await page.getByRole('button', { name: 'Load crossing example' }).click();
  await page.getByText('Loaded: Crossing example', { exact: true }).waitFor();
  const cliArgs = [
    script('demo.mjs'), '--horizon', '10', '--stride', '2', '--alpha', '0.05', '--alternative', '0.6',
    '--pairs', fileURLToPath(new URL('../docs/replay-pairs.csv', import.meta.url)),
  ];
  const replay = await downloadReplay(page);
  assert.deepEqual(replay, execFileSync(process.execPath, [...cliArgs, '--replay-csv']));
  const design = await downloadDesign(page);
  assert.deepEqual(design, execFileSync(process.execPath, [...cliArgs, '--csv']));
}

async function checkCrossingExample(page) {
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    page.getByRole('link', { name: 'Download crossing example' }).click(),
  ]);
  assert.equal(download.suggestedFilename(), 'replay-pairs.csv');
  const chunks = [];
  for await (const chunk of await download.createReadStream()) chunks.push(chunk);
  const [header, ...pairs] = Buffer.concat(chunks).toString('utf8').trimEnd().split('\n');
  assert.equal(header, 'a,b');
  assert.equal(pairs.length, 14);
}

async function checkSameFileReplay(page, file) {
  await page.locator('#horizon').fill('6');
  await page.locator('#stride').fill('5');
  await page.getByRole('button', { name: 'Calculate design' }).click();
  await page.locator('#export-design').filter({ hasText: '6 discordant pairs' }).waitFor();
  const directory = await mkdtemp(join(tmpdir(), 'crosslook-smoke-'));
  const csvPath = join(directory, 'edited.csv');
  const total = page.locator('#pair-counts div').filter({ hasText: 'Total pairs' }).locator('dd');
  try {
    for (const [data, size] of [
      ['a,b\n1,1\n1,0\n', '2'],
      ['a,b\n0,1\n0,1\n1,1\n0,0\n', '4'],
    ]) {
      await writeFile(csvPath, data);
      await file.setInputFiles(csvPath);
      await total.filter({ hasText: new RegExp(`^${size}$`) }).waitFor();
      assert.equal(await file.inputValue(), '', 'The chooser must accept the same edited file again.');
    }
    assert.match(await page.locator('#crossing-cards [data-policy="naive"]').innerText(), /No scheduled looks observed/);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

async function checkExactAlpha(page) {
  await page.locator('#horizon').fill('5');
  await page.locator('#stride').fill('5');
  const examples = [
    ['6.2499999999999999', '0.062499999999999999', 0],
    ['6.25', '0.0625', 0.0625],
    ['6.2500000000000001', '0.062500000000000001', 0.0625],
  ];

  for (const [percent, exactAlpha, risk] of examples) {
    await page.locator('#alpha').fill(percent);
    await page.getByRole('button', { name: 'Calculate design' }).click();
    await waitForTarget(page, '6.25');
    assert.equal(await page.locator('[data-metric="fixed"]').innerText(), risk === 0 ? '0.00%' : '6.25%');

    const csv = await downloadDesign(page);
    const [header, fixed] = csv.toString('utf8').trimEnd().split('\n').map(row => row.split(','));
    const fields = Object.fromEntries(header.map((field, i) => [field, fixed[i]]));
    assert.equal(fields.alpha, exactAlpha, 'The CSV must preserve the entered alpha as a fraction.');
    assert.equal(Number(fields.null_cumulative), risk);
  }

  const summary = page.locator('#replay-summary[role="status"]');
  await summary.filter({ hasText: '5 of 5 planned discordant pairs and 1 of 1 scheduled looks' })
    .waitFor({ state: 'attached' });
}

async function checkExactCeiling(page) {
  await page.locator('#horizon').fill('9');
  await page.locator('#stride').fill('1');
  for (const [target, exceeds] of [['5.4687499999999999', true], ['5.46875', false]]) {
    await page.locator('#alpha').fill(target);
    await page.getByRole('button', { name: 'Calculate design' }).click();
    await waitForTarget(page, '5.47');
    assert.equal(await page.locator('[data-metric="naive"]').innerText(), '5.47%');
    assert.equal(await page.locator('[data-metric-ceiling="naive"]').isVisible(), exceeds);
    assert.equal(await page.locator('[data-look-ceiling="naive"]').isVisible(), exceeds);
  }
}

async function waitForTarget(page, percent) {
  await page.locator('#design-summary').filter({ hasText: /scheduled looks? through/ }).waitFor();
  assert.ok((await page.locator('#export-design').innerText()).includes(`${percent}% target`));
}

function downloadDesign(page) {
  return downloadCsv(page, 'Download design CSV', 'crosslook-audit.csv');
}

function downloadReplay(page) {
  return downloadCsv(page, 'Download replay CSV', 'crosslook-replay.csv');
}

async function downloadCsv(page, name, filename) {
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    page.getByRole('button', { name }).click(),
  ]);
  assert.equal(download.suggestedFilename(), filename);
  const chunks = [];
  for await (const chunk of await download.createReadStream()) chunks.push(chunk);
  return Buffer.concat(chunks);
}

async function checkDecisionPrecision(page, file) {
  for (const [id, value] of [
    ['horizon', '7'], ['stride', '7'], ['alpha', '1.5626'], ['alternative', '99.999'],
  ]) {
    await page.locator('#' + id).fill(value);
  }
  await page.getByRole('button', { name: 'Calculate design' }).click();
  await waitForTarget(page, '1.56');
  await page.locator('label[for="view-alt"]').click();
  assert.match(await page.locator('#chart-description').innerText(), />99\.99%/);
  assert.match(await page.locator('#export-design').innerText(), /alternative A win rate of >99\.99%/);

  await file.setInputFiles({
    name: 'seven-a-wins.csv', mimeType: 'text/csv',
    buffer: Buffer.from('a,b\n\n' + '1,0\n'.repeat(4) + '\n' + '1,0\n'.repeat(3) + '0,1\n'.repeat(2)),
  });
  await page.getByText('Loaded: seven-a-wins.csv', { exact: true }).waitFor();
  assert.match(await page.locator('#replay-schedule').innerText(), /7 A wins and 0 B wins/);
  assert.match(await page.locator('#crossing-cards [data-policy="fixed"]').innerText(), /Discordance 7 \(data pair 7\)/);
  await page.getByText('Scheduled look details').click();
  await page.getByRole('columnheader', { name: 'Discordant pairs', exact: true }).waitFor();
  await page.getByRole('columnheader', { name: 'Data pair index', exact: true }).waitFor();
  await page.getByRole('columnheader', { name: 'Ordinary fixed-look p-value', exact: true }).waitFor();
  const row = await page.locator('#replay-rows').innerText();
  assert.match(row, /0\.015625/);
  assert.match(row, /Final look only \(A wins \u2264 0 or \u2265 7\)/);
}

async function checkExactEValue(page) {
  await page.locator('#alpha').fill('6.25');
  await page.getByRole('button', { name: 'Calculate design' }).click();
  await waitForTarget(page, '6.25');
  await page.locator('#csv-input').setInputFiles({
    name: 'seven-b-wins.csv', mimeType: 'text/csv',
    buffer: Buffer.from('a,b\n' + '0,1\n'.repeat(7)),
  });
  await page.getByText('Loaded: seven-b-wins.csv', { exact: true }).waitFor();
  assert.match(await page.locator('#crossing-cards [data-policy="anytime"]').innerText(), /Discordance 7 \(data pair 7\)/);
  assert.equal(await page.locator('#replay-look-7 td').nth(4).innerText(), '16');
  const csv = await downloadReplay(page);
  const [header, ...rows] = csv.toString('utf8').trimEnd().split('\n').map(row => row.split(','));
  const anytime = rows.find(row => row[header.indexOf('policy')] === 'anytime');
  assert.equal(anytime[header.indexOf('e_value')], '16');
  assert.equal(anytime[header.indexOf('first_crossing')], 'true');
}

async function checkAlternativeRounding(page) {
  const percent = '99.9999999999999999';
  await page.locator('#alternative').fill(percent);
  await page.getByRole('button', { name: 'Calculate design' }).click();
  await waitForTarget(page, '6.25');
  assert.match(await page.locator('#chart-description').innerText(), />99\.99%/);
  assert.match(await page.locator('#export-design').innerText(), /alternative A win rate of >99\.99%/);
  assert.match(await page.locator('#alternative-weight-notice').innerText(), /A-win weight rounds to 1 in binary64/);
  const csv = await downloadDesign(page);
  const [header, fixed] = csv.toString('utf8').trimEnd().split('\n').map(row => row.split(','));
  const columns = Object.fromEntries(header.map((column, i) => [column, fixed[i]]));
  assert.equal(columns.alternative, '0.999999999999999999');
  await page.locator('#alternative').fill('60');
}

async function checkTargetAnnotation(page) {
  const canvas = page.locator('#risk-chart');
  await canvas.evaluate(node => {
    const context = node.getContext('2d');
    const fillText = context.fillText;
    let plotTop;
    context.fillText = function (label, x, y, ...options) {
      // Percentage ticks are drawn from the bottom of the plot to the top.
      if (this.textAlign === 'right' && label.endsWith('%')) plotTop = y;
      if (label === '19.99% target') {
        const glyphs = this.measureText(label);
        node.dataset.targetBounds = JSON.stringify({
          left: x - glyphs.actualBoundingBoxLeft,
          right: x + glyphs.actualBoundingBoxRight,
          top: y - glyphs.actualBoundingBoxAscent,
          bottom: y + glyphs.actualBoundingBoxDescent,
          plotTop,
          width: node.clientWidth,
          height: node.clientHeight,
        });
      }
      return fillText.call(this, label, x, y, ...options);
    };
  });
  for (const [id, value] of [['horizon', '1'], ['stride', '1'], ['alpha', '19.99']]) {
    await page.locator('#' + id).fill(value);
  }
  await page.getByRole('button', { name: 'Calculate design' }).click();
  await waitForTarget(page, '19.99');
  assert.equal(await page.locator('[data-look-risk="naive"]').innerText(), '0.00%');
  assert.equal(await page.locator('[data-look-power="naive"]').innerText(), '0.00%');
  await page.locator('label[for="view-null"]').click();

  await page.locator('#risk-chart[data-target-bounds]').waitFor();
  const bounds = await canvas.getAttribute('data-target-bounds');
  assert.ok(bounds, 'The chart must draw the applied target annotation.');
  const { left, right, top, bottom, plotTop, width, height } = JSON.parse(bounds);
  assert.ok(left >= 0 && right <= width && top >= 0 && bottom <= height,
    `Target annotation is clipped inside the canvas: ${bounds}`);
  assert.ok(bottom < plotTop, `Target annotation overlaps the plot: ${bounds}`);
}

async function checkReplayLimits(page) {
  const file = page.locator('#csv-input');
  for (const [id, value] of [['horizon', '1,000'], ['stride', '1'], ['alpha', '5'], ['alternative', '80']]) {
    await page.locator('#' + id).fill(value);
  }
  await page.getByRole('button', { name: 'Calculate design' }).click();
  await page.locator('#export-design').filter({ hasText: '1,000 discordant pairs' }).waitFor();
  await file.setInputFiles({
    name: 'maximum.csv', mimeType: 'text/csv',
    buffer: Buffer.from('a,b\n' + '1,0\n0,1\n'.repeat(50000)),
  });
  await page.getByText('Loaded: maximum.csv', { exact: true }).waitFor();
  assert.match(await page.locator('#pair-counts').innerText(), /100,000/);
  assert.match(await page.locator('#replay-schedule').innerText(), /1,000 of 1,000 scheduled looks/);
  assert.match(await page.locator('#replay-schedule').innerText(), /500 A wins and 500 B wins/);
  assert.equal(await page.locator('[data-look-power]').count(), 4);
  assert.deepEqual(await page.locator('[data-look-power]').allInnerTexts(), Array(4).fill('>99.99%'));
  const chartJump = page.getByRole('spinbutton', { name: 'Jump to scheduled look (discordant pairs)' });
  await chartJump.fill('997');
  await chartJump.press('Enter');
  assert.equal(await page.getByRole('slider', { name: 'Inspect look' }).getAttribute('aria-valuetext'), '997 discordant pairs');
  await page.getByText('Scheduled look details').click();
  const replayJump = page.getByRole('spinbutton', { name: 'Jump to observed look (discordant pairs)' });
  await replayJump.fill('1000');
  await replayJump.press('Enter');
  assert.equal(await page.locator('#replay-rows tr:focus td').first().innerText(), '1,000');
  assert.equal(await page.locator('#page-summary').innerText(), '997-1,000 of 1,000');
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
    'The maximum-horizon chart and replay details must fit a 360 px viewport.');
  await file.setInputFiles({
    name: 'one-row-too-many.csv', mimeType: 'text/csv',
    buffer: Buffer.from('a,b\n' + '1,0\n'.repeat(100001)),
  });
  await page.locator('#replay-error').filter({ hasText: 'Use at most 100000 pairs.' }).waitFor();
  assert.match(await page.locator('#source-label').innerText(), /maximum\.csv/);

  const maxBytes = Buffer.alloc(4 * 1024 * 1024, ' ');
  maxBytes.write('a,b\n1,0\n');
  await file.setInputFiles({ name: 'four-mib.csv', mimeType: 'text/csv', buffer: maxBytes });
  await page.getByText('Loaded: four-mib.csv', { exact: true }).waitFor();
  await file.setInputFiles({
    name: 'one-byte-too-many.csv', mimeType: 'text/csv',
    buffer: Buffer.concat([maxBytes, Buffer.from(' ')]),
  });
  await page.locator('#replay-error').filter({ hasText: /The CSV exceeds 4 MiB/ }).waitFor();
  assert.match(await page.locator('#source-label').innerText(), /four-mib\.csv/);
}

let browser;
try {
  const origin = await waitForServer();
  const channel = browserName === 'chromium' ? process.env.CROSSLOOK_BROWSER_CHANNEL || undefined : undefined;
  browser = await browserType.launch({ channel });
  const groups = [
    ['Chart, keyboard and readouts', checkChartAndKeyboard],
    ['CSV import and recovery', checkCsvImport],
    ['Example replacement and undo', checkExampleReplacement],
    ['Crossing cards and look navigation', checkCrossingNavigation],
    ['Design and replay CSV parity', checkReplayExport],
    ['Input bounds and numerical precision', checkPrecision],
    ['CSV byte and row limits', checkReplayLimits, { viewport: { width: 360, height: 780 } }],
    ['Mobile layout and method page', checkMobileMethod, { viewport: { width: 360, height: 780 } }],
  ];
  let failures = 0;
  for (const [name, check, options] of groups) {
    try {
      await runGroup(browser, origin, check, options);
      console.log(`PASS ${name}`);
    } catch (error) {
      console.error(`FAIL ${name}\n${error.stack}`);
      failures += 1;
    }
  }
  console.log(`Browser smoke (${browserName}): ${groups.length - failures}/${groups.length} groups passed.`);
  if (failures) process.exitCode = 1;
} finally {
  try {
    await browser?.close();
  } finally {
    if (child.exitCode === null && child.signalCode === null && child.pid) {
      const closed = once(child, 'close');
      child.kill();
      await closed;
    }
  }
}
