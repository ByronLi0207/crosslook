import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const script = name => fileURLToPath(new URL('./' + name, import.meta.url));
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
  assert.equal(await page.locator('[data-metric="naive"]').innerText(), '22.73%');
  assert.equal(await page.locator('[data-metric="fixed"]').innerText(), '3.52%');
  assert.ok(await page.locator('#risk-chart').evaluate(canvas => {
    const pixels = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height).data;
    return pixels.some(value => value > 0);
  }), 'The chart canvas must be painted.');
  assert.match(await page.locator('#crossing-cards [data-policy="naive"]').innerText(), /Look 6 \(pair 8\)/);

  await page.locator('label[for="view-alt"]').click();
  assert.equal(await page.locator('[data-legend-value="naive"]').innerText(), '66.96%');
  const slider = page.getByRole('slider', { name: 'Inspect look' });
  await slider.press('ArrowLeft');
  assert.equal(await slider.getAttribute('aria-valuetext'), '99 discordant pairs');
  await page.locator('label[for="view-null"]').click();
  assert.ok(await page.getByRole('radio', { name: 'Null' }).isChecked());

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
  assert.match(await page.locator('#crossing-cards [data-policy="fixed"]').innerText(), /Final look not reached/);
  await file.setInputFiles({
    name: 'invalid.csv', mimeType: 'text/csv',
    buffer: Buffer.from('a,b\n1,0\nno,0\n'),
  });
  await page.getByText('Line 3: expected two binary values (0 or 1).', { exact: true }).waitFor();
  assert.match(await page.locator('#source-label').innerText(), /early\.csv/);

  const [download] = await Promise.all([
    page.waitForEvent('download'),
    page.getByRole('button', { name: 'Download audit CSV' }).click(),
  ]);
  assert.equal(download.suggestedFilename(), 'crosslook-audit.csv');
  const chunks = [];
  for await (const chunk of await download.createReadStream()) chunks.push(chunk);
  const cliAudit = execFileSync(process.execPath, [script('demo.mjs'), '--csv']);
  assert.deepEqual(Buffer.concat(chunks), cliAudit, 'Browser export must match CLI bytes after importing pairs.');

  await page.getByRole('button', { name: 'Load synthetic example' }).click();
  await page.getByText('Loaded: Synthetic example', { exact: true }).waitFor();
  assert.equal(await page.locator('#replay-error').isVisible(), false);

  await checkDecisionPrecision(page, file);

  await page.setViewportSize({ width: 360, height: 780 });
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
    'The page must fit a 360 px viewport.');
  await page.getByRole('link', { name: 'Calculation details' }).click();
  assert.match(page.url(), /\/crosslook\/method\.html$/);
  await page.getByRole('heading', { name: 'Four rejection rules' }).waitFor();
  assert.deepEqual(issues, []);
}

async function checkDecisionPrecision(page, file) {
  for (const [id, value] of [
    ['horizon', '7'], ['stride', '7'], ['alpha', '1.5626'], ['alternative', '99.999'],
  ]) {
    await page.locator('#' + id).fill(value);
  }
  await page.getByRole('button', { name: 'Update audit' }).click();
  await page.locator('label[for="view-alt"]').click();
  assert.match(await page.locator('#chart-description').innerText(), /99\.999%/);
  assert.match(await page.locator('#export-design').innerText(), /1\.5626%/);

  await file.setInputFiles({
    name: 'seven-a-wins.csv', mimeType: 'text/csv',
    buffer: Buffer.from('a,b\n' + '1,0\n'.repeat(7) + '0,1\n'.repeat(2)),
  });
  await page.getByText('Loaded: seven-a-wins.csv', { exact: true }).waitFor();
  assert.match(await page.locator('#replay-schedule').innerText(), /7 A wins and 0 B wins/);
  assert.match(await page.locator('#crossing-cards [data-policy="fixed"]').innerText(), /Look 7 \(pair 7\)/);
  await page.getByText('Scheduled look details').click();
  const row = await page.locator('#replay-rows').innerText();
  assert.match(row, /0\.015625/);
  assert.match(row, /Final look only \(A wins \u2264 0 or \u2265 7\)/);
}

let browser;
try {
  const origin = await waitForServer();
  browser = await chromium.launch({ channel: process.env.CROSSLOOK_BROWSER_CHANNEL || undefined });
  const page = await browser.newPage({ viewport: { width: 1440, height: 1030 } });
  page.setDefaultTimeout(5000);
  await runSmoke(page, origin);
  console.log('Browser smoke passed: Pages subpath, canvas, keyboard, CSV replay and recovery, export parity, decision precision, and mobile layout.');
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
