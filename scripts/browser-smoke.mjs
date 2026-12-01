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

async function runSmoke(page, origin) {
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

  const landing = await page.goto(new URL('crosslook/', origin).href);
  assert.equal(landing.status(), 200);
  await page.locator('[data-metric="naive"]').filter({ hasText: '22.73%' }).waitFor();
  assert.equal(await page.locator('[data-metric="naive"]').innerText(), '22.73%');
  assert.equal(await page.locator('[data-metric="fixed"]').innerText(), '3.52%');
  assert.ok(await page.locator('#risk-chart').evaluate(canvas => {
    const pixels = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height).data;
    return pixels.some(value => value > 0);
  }), 'The chart canvas must be painted.');
  assert.match(await page.locator('#crossing-cards [data-policy="naive"]').innerText(), /Discordance 6 \(data pair 8\)/);
  await page.getByLabel(/target false-positive rate.*percent/i).waitFor();
  await page.getByLabel(/alternative A win rate.*percent/i).waitFor();

  await page.locator('label[for="view-alt"]').click();
  await page.locator('#chart-description').filter({ hasText: /rejection in either direction/i }).waitFor();
  assert.equal(await page.locator('[data-legend-value="naive"]').innerText(), '66.96%');
  const comparison = page.getByRole('table', { name: /^Cumulative probabilities at selected look/ });
  assert.equal(await comparison.locator('[data-look-risk="naive"]').innerText(), '22.73%');
  assert.equal(await comparison.locator('[data-look-power="naive"]').innerText(), '66.96%');
  assert.equal(await comparison.locator('[data-look-cutoff="fixed"]').innerText(), '\u2264 39 or \u2265 61');
  const slider = page.getByRole('slider', { name: 'Inspect look' });
  await slider.press('ArrowLeft');
  assert.equal(await slider.getAttribute('aria-valuetext'), '99 discordant pairs');
  assert.equal(await comparison.locator('[data-look-cutoff="fixed"]').innerText(), 'No rejection boundary');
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

  await checkDesignInputBounds(page);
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
  await page.getByText('Line 3: expected two binary values (0 or 1).', { exact: true }).waitFor();
  assert.match(await page.locator('#source-label').innerText(), /early\.csv/);

  const csv = await downloadDesign(page);
  const cliAudit = execFileSync(process.execPath, [script('demo.mjs'), '--csv']);
  assert.deepEqual(csv, cliAudit, 'Browser export must match CLI bytes after importing pairs.');

  await page.getByRole('button', { name: 'Load synthetic example' }).click();
  await page.getByText('Loaded: Synthetic example', { exact: true }).waitFor();
  assert.equal(await page.locator('#replay-error').isVisible(), false);

  await checkSameFileReplay(page, file);
  await checkCrossingPreset(page, origin);
  await page.getByRole('button', { name: 'Load synthetic example' }).click();
  await page.getByText('Loaded: Synthetic example', { exact: true }).waitFor();
  await checkExactAlpha(page);
  await checkDecisionPrecision(page, file);
  await checkAlternativeRounding(page);
  await checkReplayLimits(page, file);

  await page.setViewportSize({ width: 360, height: 780 });
  await checkTargetAnnotation(page);
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
    'The page must fit a 360 px viewport.');
  await page.getByRole('link', { name: 'Calculation details' }).click();
  assert.match(page.url(), /\/crosslook\/method\.html$/);
  await page.getByRole('heading', { name: 'Four rejection rules' }).waitFor();
  assert.deepEqual(issues, []);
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
  await page.unroute(fixtureUrl, abort);

  await button.click();
  await page.getByText('Loaded: Crossing example', { exact: true }).waitFor();
  assert.deepEqual(await Promise.all(fields.map(field => field.inputValue())), ['10', '2', '5', '60']);
  assert.match(await getApplied(), /10 discordant pairs, a look stride of 2, a 5% target/);
  assert.match(await page.locator('#replay-schedule').innerText(), /6 A wins and 4 B wins/);
  assert.match(await page.locator('#crossing-cards [data-policy="naive"]').innerText(), /Discordance 6 \(data pair 7\)/);
  assert.equal(await page.locator('#replay-error').isVisible(), false);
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

async function waitForTarget(page, percent) {
  await page.locator('#export-design').filter({ hasText: `${percent}% target` }).waitFor();
}

async function downloadDesign(page) {
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    page.getByRole('button', { name: 'Download audit CSV' }).click(),
  ]);
  assert.equal(download.suggestedFilename(), 'crosslook-audit.csv');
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

async function checkReplayLimits(page, file) {
  for (const [id, value] of [['horizon', '1000'], ['stride', '1'], ['alpha', '5']]) {
    await page.locator('#' + id).fill(value);
  }
  await page.getByRole('button', { name: 'Update audit' }).click();
  await waitForTarget(page, '5');
  await file.setInputFiles({
    name: 'maximum.csv', mimeType: 'text/csv',
    buffer: Buffer.from('a,b\n' + '1,0\n0,1\n'.repeat(50000)),
  });
  await page.getByText('Loaded: maximum.csv', { exact: true }).waitFor();
  assert.match(await page.locator('#pair-counts').innerText(), /100,000/);
  assert.match(await page.locator('#replay-schedule').innerText(), /1,000 of 1,000 scheduled looks/);
  assert.match(await page.locator('#replay-schedule').innerText(), /500 A wins and 500 B wins/);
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
  const page = await browser.newPage({ viewport: { width: 1440, height: 1030 } });
  page.setDefaultTimeout(5000);
  await runSmoke(page, origin);
  console.log(`Browser smoke passed (${browserName}): Pages subpath, chart, keyboard, worker replay and recovery, export parity, exact alpha, accessible readouts, and mobile layout.`);
  console.log('CSV limits passed: 4 MiB and 100,000 pairs accepted, one extra byte or pair rejected.');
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
