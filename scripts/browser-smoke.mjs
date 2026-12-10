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

async function checkCsvImport(page, origin) {
  await checkCrossingExample(page);
  const file = page.locator('#csv-input');
  await page.evaluate(() => {
    const postMessage = Worker.prototype.postMessage;
    Worker.prototype.postMessage = function (message, ...options) {
      if (typeof message.csv === 'string' && globalThis.initialReplayReusedAudit === undefined) {
        globalThis.initialReplayReusedAudit = message.appliedAudit?.config.horizon === 100
          && message.config === undefined;
      }
      return postMessage.call(this, message, ...options);
    };
  });
  const workerStarted = page.waitForEvent('worker');
  const [chooser] = await Promise.all([
    page.waitForEvent('filechooser'),
    page.getByRole('button', { name: 'Choose CSV file' }).click(),
  ]);
  await chooser.setFiles({
    name: 'early.csv', mimeType: 'text/csv',
    buffer: Buffer.from('a,b\n1,1\n' + '1,0\n'.repeat(6)),
  });
  await page.getByText('Loaded: early.csv', { exact: true }).waitFor();
  const worker = await workerStarted;
  assert.equal(worker.url(), new URL('crosslook/audit-worker.mjs', origin).href);
  assert.equal(await page.evaluate(() => globalThis.initialReplayReusedAudit), true);
  assert.match(await page.locator('#replay-schedule').innerText(), /6 of 100/);
  assert.match(await page.locator('#replay-summary').innerText(), /6 of 100/);
  assert.match(await page.locator('#crossing-cards [data-policy="fixed"]').innerText(), /Final look not reached/);
  assert.match(await page.locator('#crossing-cards [data-policy="spending"]').innerText(), /No rejection yet/);
  await file.setInputFiles({
    name: 'invalid.csv', mimeType: 'text/csv',
    buffer: Buffer.from('a,b\n1,0\nno,0\n'),
  });
  await page.locator('#replay-error').filter({ hasText: /Line 3, column 1 \(a\).*0 or 1/ }).waitFor();
  assert.match(await page.locator('#source-label').innerText(), /early\.csv/);

  const csv = await downloadDesign(page);
  const cliAudit = execFileSync(process.execPath, [script('demo.mjs'), '--csv']);
  assert.deepEqual(csv, cliAudit, 'Browser export must match CLI bytes after importing pairs.');

  await page.getByRole('button', { name: 'Load synthetic example' }).click();
  await page.getByText('Loaded: Synthetic example', { exact: true }).waitFor();
  assert.equal(await page.locator('#replay-error').isVisible(), false);

  await file.setInputFiles({
    name: 'spreadsheet.csv', mimeType: 'text/csv',
    buffer: Buffer.from('\uFEFF\r\n A , " B " \r\n1,0\r\n\r\n1,1\r\n0,1\r\n'),
  });
  await page.getByText('Loaded: spreadsheet.csv', { exact: true }).waitFor();
  const replay = await downloadReplay(page);
  const firstLooks = replay.toString('utf8').split('\n').slice(1, 3);
  assert.deepEqual(firstLooks.map(row => row.split(',').slice(5, 9)), [
    ['1', 'true', '1', '1'], ['2', 'true', '3', '1'],
  ]);

  await file.setInputFiles({
    name: 'missing-outcome.csv', mimeType: 'text/csv',
    buffer: Buffer.from('\uFEFF A , " B " \r\n1,0\r\n\r\n1,\r\n'),
  });
  await page.locator('#replay-error').filter({ hasText: /Line 4, column 2 \(b\).*0 or 1/ }).waitFor();
  assert.match(await page.locator('#source-label').innerText(), /spreadsheet\.csv/);
  assert.deepEqual(await downloadReplay(page), replay);

  await checkSameFileReplay(page, file);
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
    ['stride', '1.0000000000000000001', /look stride/i],
    ['alpha', '0.5', /false-positive target/i],
    ['alternative', '100.000000000000000001', /alternative/i],
    ['alternative', '-1e-998', /alternative/i],
  ];
  for (const [id, input, error] of examples) {
    const field = page.locator('#' + id);
    const original = await field.inputValue();
    await field.fill(input);
    await page.getByRole('button', { name: 'Update audit' }).click();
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

async function checkCrossingPreset(page, origin) {
  const button = page.getByRole('button', { name: 'Load crossing example' });
  await page.locator('#csv-input').setInputFiles({
    name: 'preset-original.csv', mimeType: 'text/csv',
    buffer: Buffer.from('a,b\n' + '1,0\n0,1\n'.repeat(30)),
  });
  await page.getByText('Loaded: preset-original.csv', { exact: true }).waitFor();
  await page.getByRole('slider', { name: 'Inspect look' }).press('ArrowLeft');
  await page.getByText('Scheduled look details').click();
  await page.getByRole('button', { name: 'Next', exact: true }).click();
  const previousReplay = await downloadReplay(page);
  const fixtureUrl = new URL('crosslook/replay-pairs.csv', origin).href;
  const abort = route => route.abort();
  await page.route(fixtureUrl, abort);
  const getApplied = () => page.locator('#export-design').innerText();
  const previousDesign = await getApplied();
  const previousSource = await page.locator('#source-label').innerText();
  const fields = ['horizon', 'stride', 'alpha', 'alternative'].map(id => page.locator('#' + id));
  await fields[3].fill('55');
  const previousDraft = await Promise.all(fields.map(field => field.inputValue()));
  await button.click();
  await page.locator('#replay-error').filter({ hasText: 'The crossing example could not be loaded.' }).waitFor();
  assert.equal(await getApplied(), previousDesign);
  assert.equal(await page.locator('#source-label').innerText(), previousSource);
  assert.deepEqual(await Promise.all(fields.map(field => field.inputValue())), previousDraft);
  assert.deepEqual(await Promise.all(fields.map(field => field.isEnabled())), [true, true, true, true]);
  await page.unroute(fixtureUrl, abort);

  await page.evaluate(() => {
    AbortSignal.smokeOriginalTimeout = AbortSignal.timeout;
    AbortSignal.timeout = milliseconds => AbortSignal.smokeOriginalTimeout(Math.min(milliseconds, 100));
  });
  // Leave the intercepted request unanswered until its abort signal expires.
  const stall = () => {};
  await page.route(fixtureUrl, stall);
  try {
    await Promise.all([page.waitForRequest(fixtureUrl), button.click()]);
    await page.locator('#replay-error').filter({ hasText: 'The crossing example could not be loaded.' }).waitFor();
    assert.equal(await getApplied(), previousDesign);
    assert.deepEqual(await Promise.all(fields.map(field => field.inputValue())), previousDraft);
    assert.deepEqual(await Promise.all(fields.map(field => field.isEnabled())), [true, true, true, true]);
  } finally {
    await page.unroute(fixtureUrl, stall);
    await page.evaluate(() => {
      AbortSignal.timeout = AbortSignal.smokeOriginalTimeout;
      delete AbortSignal.smokeOriginalTimeout;
    });
  }

  const { promise: responseAllowed, resolve: allowResponse } = Promise.withResolvers();
  await page.route(fixtureUrl, async route => {
    await responseAllowed;
    await route.continue();
  });
  try {
    await Promise.all([page.waitForRequest(fixtureUrl), button.click()]);
    await page.locator('#replay-progress').filter({ hasText: 'Loading crossing example' }).waitFor();
    assert.deepEqual(await Promise.all(fields.map(field => field.isDisabled())), [true, true, true, true]);
    assert.equal(await fields[3].inputValue(), '55');
    assert.equal(await getApplied(), previousDesign);
    assert.equal(await page.locator('#source-label').innerText(), previousSource);
  } finally {
    allowResponse();
  }
  await page.getByText('Loaded: Crossing example', { exact: true }).waitFor();
  assert.deepEqual(await Promise.all(fields.map(field => field.isEnabled())), [true, true, true, true]);
  assert.deepEqual(await Promise.all(fields.map(field => field.inputValue())), ['10', '2', '5', '60']);
  assert.match(await getApplied(), /10 discordant pairs, a look stride of 2, a 5% target/);
  assert.match(await page.locator('#replay-schedule').innerText(), /Replay window.*10 discordant pairs.*6 A wins and 4 B wins/);
  assert.match(await page.locator('#crossing-cards [data-policy="naive"]').innerText(), /First rejection.*Discordance 6 \(data pair 7\)/);
  assert.match(await page.locator('#replay-guidance').innerText(), /retrospective/i);
  assert.equal(await page.locator('#replay-error').isVisible(), false);
  assert.match(await button.getAttribute('aria-describedby'), /preset-help/);
  assert.match(await page.locator('#preset-help').innerText(), /replace.*plan and replay/i);

  const chartJump = page.getByRole('spinbutton', { name: 'Jump to scheduled look (discordant pairs)' });
  await chartJump.fill('7');
  await chartJump.press('Enter');
  assert.equal(await chartJump.getAttribute('aria-invalid'), 'true');
  assert.equal(await page.getByRole('slider', { name: 'Inspect look' }).getAttribute('aria-valuetext'), '10 discordant pairs');

  const undo = page.getByRole('button', { name: 'Undo example replacement' });
  assert.equal(await undo.count(), 1, 'Replacing the plan and replay must offer Undo.');
  await undo.click();
  assert.equal(await getApplied(), previousDesign);
  assert.equal(await page.locator('#source-label').innerText(), previousSource);
  assert.deepEqual(await Promise.all(fields.map(field => field.inputValue())), previousDraft);
  assert.match(await page.locator('#design-summary').innerText(), /Edits pending/);
  assert.equal(await page.getByRole('slider', { name: 'Inspect look' }).getAttribute('aria-valuetext'), '99 discordant pairs');
  assert.equal(await page.locator('#page-summary').innerText(), '13-24 of 60');
  assert.deepEqual(await downloadReplay(page), previousReplay);

  await page.getByRole('button', { name: 'Update audit' }).click();
  await page.locator('#export-design').filter({ hasText: '55% alternative A win rate' }).waitFor();
  assert.equal(await page.locator('#source-label').innerText(), previousSource);
  assert.match(await page.locator('#replay-summary').textContent(), /60 of 100 planned discordant pairs/);

  await button.click();
  await page.getByText('Loaded: Crossing example', { exact: true }).waitFor();
  await page.getByRole('button', { name: 'Restore synthetic plan and replay' }).click();
  await page.getByText('Loaded: Synthetic example', { exact: true }).waitFor();
  assert.deepEqual(await Promise.all(fields.map(field => field.inputValue())), ['100', '1', '5', '60']);
  assert.equal(await getApplied(), previousDesign);
  assert.match(await page.locator('#replay-summary').textContent(), /100 of 100 planned discordant pairs/);
}

async function checkWorkerRecovery(page, fault) {
  await page.clock.install();
  await page.evaluate(() => {
    const { postMessage, terminate, addEventListener, removeEventListener } = Worker.prototype;
    const fault = { terminations: [], listeners: new Map() };
    globalThis.workerFault = fault;
    Worker.prototype.postMessage = function (message, ...options) {
      if (!fault.blocked) {
        fault.blocked = this;
        return;
      }
      fault.replacement = this;
      return postMessage.call(this, message, ...options);
    };
    Worker.prototype.terminate = function (...options) {
      fault.terminations.push(this);
      return terminate.apply(this, options);
    };
    Worker.prototype.addEventListener = function (type, listener, options) {
      if (!fault.listeners.has(this)) fault.listeners.set(this, new Set());
      fault.listeners.get(this).add(listener);
      return addEventListener.call(this, type, listener, options);
    };
    Worker.prototype.removeEventListener = function (type, listener, options) {
      fault.listeners.get(this).delete(listener);
      return removeEventListener.call(this, type, listener, options);
    };
  });

  const applied = page.locator('#export-design');
  const previousDesign = await applied.innerText();
  const previousReplay = await page.locator('#replay-summary').textContent();
  const beforeCsv = await downloadDesign(page);
  const beforeReplayCsv = await downloadReplay(page);
  const submit = page.getByRole('button', { name: 'Update audit' });
  const selectable = [submit, ...['#select-csv', '#demo-button', '#crossing-example-button'].map(selector => page.locator(selector))];
  await page.locator('#alternative').fill('55');
  await submit.click();
  await page.waitForFunction(() => globalThis.workerFault.blocked);
  assert.deepEqual(await Promise.all(selectable.map(button => button.isDisabled())), [true, true, true, true]);
  if (fault === 'timeout') {
    await page.clock.fastForward(30_000);
  } else {
    await page.evaluate(() => globalThis.workerFault.blocked.dispatchEvent(new MessageEvent('messageerror')));
  }
  const error = fault === 'timeout' ? /worker did not respond in time/i : /worker returned an unreadable reply/i;
  await page.locator('#design-error').filter({ hasText: error }).waitFor();
  assert.equal(await page.locator('#design-progress').innerText(), '');
  assert.equal(await applied.innerText(), previousDesign);
  assert.equal(await page.locator('#replay-summary').textContent(), previousReplay);
  assert.deepEqual(await downloadDesign(page), beforeCsv);
  assert.deepEqual(await downloadReplay(page), beforeReplayCsv);
  assert.equal(await page.locator('#alternative').inputValue(), '55');
  assert.deepEqual(await Promise.all(selectable.map(button => button.isEnabled())), [true, true, true, true]);
  assert.ok(await page.evaluate(() => {
    const { blocked, terminations, listeners } = globalThis.workerFault;
    return terminations.length === 1 && terminations[0] === blocked && listeners.get(blocked)?.size === 0;
  }), 'The failed worker must be terminated with all request handlers cleared.');

  await submit.click();
  await applied.filter({ hasText: '55% alternative A win rate' }).waitFor();
  await page.clock.fastForward(30_000);
  assert.equal(await page.locator('#design-error').isVisible(), false);
  assert.ok(await page.evaluate(() => {
    const { blocked, replacement, listeners, terminations } = globalThis.workerFault;
    return replacement && replacement !== blocked
      && listeners.get(replacement)?.size === 0 && terminations.length === 1;
  }), 'Retry must use a new worker and clear request listeners and deadlines.');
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
  await page.getByRole('button', { name: 'Update audit' }).click();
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
    await page.getByRole('button', { name: 'Update audit' }).click();
    await waitForTarget(page, percent);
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
    await page.getByRole('button', { name: 'Update audit' }).click();
    await waitForTarget(page, target);
    assert.equal(await page.locator('[data-metric="naive"]').innerText(), '5.47%');
    assert.equal(await page.locator('[data-metric-ceiling="naive"]').isVisible(), exceeds);
    assert.equal(await page.locator('[data-look-ceiling="naive"]').isVisible(), exceeds);
  }
}

async function waitForTarget(page, percent) {
  await page.locator('#export-design').filter({ hasText: `${percent}% target` }).waitFor();
}

function downloadDesign(page) {
  return downloadCsv(page, 'Download audit CSV', 'crosslook-audit.csv');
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
  await page.getByRole('button', { name: 'Update audit' }).click();
  await waitForTarget(page, '1.5626');
  await page.locator('label[for="view-alt"]').click();
  assert.match(await page.locator('#chart-description').innerText(), /99\.999%/);
  assert.match(await page.locator('#export-design').innerText(), /1\.5626%/);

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
  await page.getByRole('button', { name: 'Update audit' }).click();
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
  await page.getByRole('button', { name: 'Update audit' }).click();
  await page.locator('#export-design').filter({ hasText: `${percent}% alternative A win rate` }).waitFor();
  assert.match(await page.locator('#chart-description').innerText(), /99\.9999999999999999%/);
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
    context.fillText = function (label, x, y, ...options) {
      if (label === '19.99% target') {
        const glyphs = this.measureText(label);
        node.dataset.targetBounds = JSON.stringify({
          left: x - glyphs.actualBoundingBoxLeft,
          right: x + glyphs.actualBoundingBoxRight,
          top: y - glyphs.actualBoundingBoxAscent,
          bottom: y + glyphs.actualBoundingBoxDescent,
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
  await page.getByRole('button', { name: 'Update audit' }).click();
  await waitForTarget(page, '19.99');
  assert.equal(await page.locator('[data-look-risk="naive"]').innerText(), '0.00%');
  assert.equal(await page.locator('[data-look-power="naive"]').innerText(), '0.00%');
  await page.locator('label[for="view-null"]').click();

  await page.locator('#risk-chart[data-target-bounds]').waitFor();
  const bounds = await canvas.getAttribute('data-target-bounds');
  assert.ok(bounds, 'The chart must draw the applied target annotation.');
  const { left, right, top, bottom, width, height } = JSON.parse(bounds);
  assert.ok(left >= 0 && right <= width && top >= 0 && bottom <= height,
    `Target annotation is clipped inside the canvas: ${bounds}`);
}

async function checkReplayLimits(page) {
  const file = page.locator('#csv-input');
  for (const [id, value] of [['horizon', '1000'], ['stride', '1'], ['alpha', '5'], ['alternative', '80']]) {
    await page.locator('#' + id).fill(value);
  }
  await page.getByRole('button', { name: 'Update audit' }).click();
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
    ['Crossing preset and draft controls', checkCrossingPreset],
    ['Worker timeout and retry', page => checkWorkerRecovery(page, 'timeout')],
    ['Worker message error and retry', page => checkWorkerRecovery(page, 'messageerror')],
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
