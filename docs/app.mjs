import {
  alternativeWeightNotice, audit, auditCsv, DEFAULT_CONFIG, demoPairs, formatProbability,
  MAX_PAIRS, noCrossingStatus, parseAlternativeDecimal, parseWholeNumber, POLICY_LABELS,
  replay, replayCsv, scaleDecimal,
} from './engine.mjs';

const plotOrder = ['fixed', 'anytime', 'spending', 'naive'];
const policyColors = {
  naive: '#b93d29',
  fixed: '#586573',
  spending: '#087066',
  anytime: '#3655a4',
};
const policyDashes = {
  naive: [],
  fixed: [6, 4],
  spending: [2, 3],
  anytime: [9, 4],
};
const policyKeys = ['naive', ...Object.keys(POLICY_LABELS).filter(key => key !== 'naive')];
const number = new Intl.NumberFormat('en-US');
const axisPercent = new Intl.NumberFormat('en-US', { style: 'percent', maximumFractionDigits: 2 });
const statistic = new Intl.NumberFormat('en-US', { maximumSignificantDigits: 6 });
const PAGE_SIZE = 12;
const MAX_CSV_BYTES = 4 * 1024 * 1024;
const ANALYSIS_TIMEOUT_MS = 15_000;
const CROSSING_DESIGN = { ...DEFAULT_CONFIG, horizon: 10, stride: 2 };

const byId = (id) => document.getElementById(id);
const designForm = byId('design-form');
const slider = byId('look-slider');
const chart = byId('risk-chart');
const context = chart.getContext('2d');
const fileInput = byId('csv-input');
const legendRows = byId('chart-legend-rows');
const legendCells = {};
const analysisButtons = [
  designForm.querySelector('button[type="submit"]'), byId('select-csv'),
  byId('demo-button'), byId('crossing-example-button'),
];

let currentAudit;
let currentReplay;
let selectedIndex = 0;
let scenario = 'null';
let plot;
let activeCsv = null;
let source = 'Synthetic example';
let pageIndex = 0;
let analysisPending = false;
let worker;
let analysisId = 0;
let invalidDesignInput;

function element(tag, content, className) {
  const node = document.createElement(tag);
  if (content !== undefined) node.textContent = content;
  if (className) node.className = className;
  return node;
}

function showError(id, error) {
  const node = byId(id);
  node.hidden = !error;
  node.textContent = error?.message ?? '';
}

function formatStatistic(value) {
  return value !== 0 && (value < 0.0001 || value >= 10000)
    ? value.toExponential(5)
    : statistic.format(value);
}

function createLegend() {
  for (const key of policyKeys) {
    const row = element('tr');
    row.dataset.policy = key;
    const heading = element('th');
    heading.scope = 'row';
    const line = element('span', '', 'legend-line');
    line.setAttribute('aria-hidden', 'true');
    heading.append(line, element('span', POLICY_LABELS[key]));
    const risk = element('td');
    risk.dataset.lookRisk = key;
    const power = element('td');
    power.dataset.lookPower = key;
    const cutoff = element('td');
    cutoff.dataset.lookCutoff = key;
    legendCells[key] = { risk, power, cutoff };
    row.append(heading, risk, power, cutoff);
    legendRows.append(row);
  }
}

function selectedProbability(key) {
  const row = currentAudit.policies[key].rows[selectedIndex];
  return scenario === 'null' ? row.nullCumulative : row.altCumulative;
}

function describeScenario() {
  const { alpha, alternative } = currentAudit.config;
  byId('chart-description').textContent = scenario === 'null'
    ? `Cumulative false-positive risk when A and B are equally likely to win. The target is ${formatAppliedPercent(alpha)}.`
    : `Power counts rejection in either direction when A wins ${formatAppliedPercent(alternative)} of discordant pairs. The rules can attain different false-positive rates under the null.`;
  for (const [key, { risk, power }] of Object.entries(legendCells)) {
    const [active, inactive] = scenario === 'null' ? [risk, power] : [power, risk];
    active.dataset.legendValue = key;
    delete inactive.dataset.legendValue;
  }
}

function updateInspection(index) {
  selectedIndex = index;
  const look = currentAudit.looks[index];
  slider.value = String(index);
  slider.setAttribute('aria-valuetext', `${number.format(look)} discordant pairs`);
  byId('look-number').textContent = number.format(look);
  byId('selected-look-caption').textContent = `Cumulative probabilities at selected look (${number.format(look)} discordant pairs)`;
  const readout = [];
  for (const key of policyKeys) {
    const { nullCumulative, altCumulative, lower, upper } = currentAudit.policies[key].rows[index];
    const { risk, power, cutoff } = legendCells[key];
    risk.textContent = formatProbability(nullCumulative);
    power.textContent = formatProbability(altCumulative);
    cutoff.textContent = lower === null ? 'No rejection boundary' : formatCutoffs(lower, upper);
    readout.push(`${POLICY_LABELS[key]} ${scenario === 'null' ? risk.textContent : power.textContent}`);
  }
  byId('chart-summary').textContent = `Through ${number.format(look)} discordant pairs under the ${scenario === 'null' ? 'null' : 'alternative'}, ${readout.join(', ')}.`;
  drawChart();
}

function yAxis() {
  const values = Object.values(currentAudit.policies);
  const max = scenario === 'null'
    ? Math.max(Number(currentAudit.config.alpha), ...values.map((policy) => policy.nullRisk))
    : Math.max(0.05, ...values.map((policy) => policy.power));
  const steps = [0.01, 0.02, 0.025, 0.05, 0.1, 0.2, 0.25];
  const step = steps.find((value) => value >= max / 5) ?? steps.at(-1);
  return { step, top: Math.min(1, Math.ceil(max / step + 1e-9) * step) };
}

function drawChart() {
  if (!context || !currentAudit) return;
  const width = chart.clientWidth;
  const height = chart.clientHeight;
  if (!width || !height) return;

  const scale = window.devicePixelRatio || 1;
  const pixelWidth = Math.round(width * scale);
  const pixelHeight = Math.round(height * scale);
  if (chart.width !== pixelWidth || chart.height !== pixelHeight) {
    chart.width = pixelWidth;
    chart.height = pixelHeight;
  }
  context.setTransform(scale, 0, 0, scale, 0, 0);
  context.clearRect(0, 0, width, height);

  const { horizon, alpha } = currentAudit.config;
  const { step, top } = yAxis();
  const left = 43;
  const right = width - 19;
  const ceiling = 12;
  const floor = height - 41;
  const x = (look) => left + look / horizon * (right - left);
  const y = (value) => floor - value / top * (floor - ceiling);
  plot = { left, right, horizon };

  context.font = '11px system-ui, sans-serif';
  context.fillStyle = '#516164';
  context.textAlign = 'right';
  context.textBaseline = 'middle';
  context.lineWidth = 1;
  for (let tick = 0; tick <= Math.round(top / step); tick += 1) {
    const value = tick * step;
    const rowY = y(value);
    context.strokeStyle = tick === 0 ? '#8a9791' : '#e1e5dc';
    context.beginPath();
    context.moveTo(left, rowY);
    context.lineTo(right, rowY);
    context.stroke();
    context.fillText(axisPercent.format(value), left - 7, rowY);
  }

  const tickCount = Math.min(horizon, width < 385 ? 4 : 5);
  const roughXStep = horizon / tickCount;
  const decimalUnit = 10 ** Math.floor(Math.log10(roughXStep));
  const xStep = ([1, 2, 2.5, 5, 10].find((value) => value * decimalUnit >= roughXStep) ?? 10) * decimalUnit;
  const ticks = [0];
  for (let n = xStep; n < horizon; n += xStep) {
    if (Number.isInteger(n) && right - x(n) >= 25) ticks.push(n);
  }
  ticks.push(horizon);
  context.textAlign = 'center';
  for (const n of ticks) context.fillText(number.format(n), x(n), floor + 12);
  context.fillText('Discordant pairs', (left + right) / 2, height - 7);

  if (scenario === 'null') {
    const targetY = y(Number(alpha));
    context.strokeStyle = '#8e7751';
    context.setLineDash([3, 4]);
    context.beginPath();
    context.moveTo(left, targetY);
    context.lineTo(right, targetY);
    context.stroke();
    context.setLineDash([]);
    const exactLabel = `${formatAppliedPercent(alpha)} target`;
    const label = context.measureText(exactLabel).width <= right - left - 14 ? exactLabel : 'Target';
    const labelY = targetY - ceiling >= 17 ? targetY - 10 : targetY + 10;
    context.fillStyle = '#fffef9';
    context.fillRect(left + 5, labelY - 7, context.measureText(label).width + 5, 14);
    context.fillStyle = '#775d36';
    context.textAlign = 'left';
    context.fillText(label, left + 7, labelY);
  }

  context.lineJoin = 'round';
  for (const key of plotOrder) {
    const rows = currentAudit.policies[key].rows;
    context.strokeStyle = policyColors[key];
    context.lineWidth = key === 'naive' ? 2.6 : 2;
    context.setLineDash(policyDashes[key]);
    context.beginPath();
    context.moveTo(left, floor);
    let previous = floor;
    for (const row of rows) {
      const rowX = x(row.n);
      const rowY = y(scenario === 'null' ? row.nullCumulative : row.altCumulative);
      context.lineTo(rowX, previous);
      context.lineTo(rowX, rowY);
      previous = rowY;
    }
    context.stroke();
  }

  const selectedX = x(currentAudit.looks[selectedIndex]);
  context.lineWidth = 1;
  context.setLineDash([3, 4]);
  context.strokeStyle = '#a3aba5';
  context.beginPath();
  context.moveTo(selectedX, ceiling);
  context.lineTo(selectedX, floor);
  context.stroke();
  context.setLineDash([]);
  for (const key of plotOrder) {
    context.beginPath();
    context.arc(selectedX, y(selectedProbability(key)), key === 'naive' ? 4 : 3.5, 0, 2 * Math.PI);
    context.fillStyle = policyColors[key];
    context.fill();
    context.strokeStyle = '#fffef9';
    context.stroke();
  }
}

function showAudit(result) {
  currentAudit = result;
  describeScenario();
  for (const key of policyKeys) {
    document.querySelector(`[data-metric="${key}"]`).textContent = formatProbability(result.policies[key].nullRisk);
  }
  slider.max = String(result.looks.length - 1);
  slider.disabled = result.looks.length === 1;
  updateInspection(result.looks.length - 1);
  describeDesign();
  const { horizon, stride, alpha, alternative } = result.config;
  byId('alternative-weight-notice').textContent = alternativeWeightNotice(alternative);
  byId('export-design').textContent = `Applied design uses ${number.format(horizon)} discordant pairs, a look stride of ${number.format(stride)}, a ${formatAppliedPercent(alpha)} target and a ${formatAppliedPercent(alternative)} alternative A win rate.`;
}

function describeDesign() {
  const result = currentAudit;
  let edited = true;
  try {
    const draft = designFromInputs();
    edited = draft.horizon !== result.config.horizon || draft.stride !== result.config.stride
      || draft.alpha !== scaleDecimal(result.config.alpha)
      || draft.alternative !== scaleDecimal(result.config.alternative);
  } catch {
    // An incomplete draft still differs from the applied design.
  }
  const count = number.format(result.looks.length);
  const unit = result.looks.length === 1 ? 'look' : 'looks';
  const summary = byId('design-summary');
  const message = edited
    ? 'Edits pending. Select Update audit to apply them to the chart, replay and CSV.'
    : `${count} scheduled ${unit} through ${number.format(result.config.horizon)} discordant pairs.`;
  if (summary.textContent !== message) summary.textContent = message;
}

function crossingDescription(crossing, policy, observedLooks, reachedHorizon) {
  if (crossing) return `Discordance ${number.format(crossing.n)} (data pair ${number.format(crossing.pairIndex)})`;
  return noCrossingStatus(policy, observedLooks, reachedHorizon);
}

function formatCutoffs(lower, upper) {
  return `≤ ${number.format(lower)} or ≥ ${number.format(upper)}`;
}

function showReplay(observed) {
  currentReplay = observed;
  pageIndex = 0;
  const { pairCount, concordant, discordant, aWins, bWins, monitored, monitoredAWins, monitoredBWins, firstCrossings, rows } = currentReplay;
  const horizon = currentAudit.config.horizon;
  byId('source-label').textContent = `Loaded: ${source}`;
  const counts = [['Total pairs', pairCount], ['Concordant', concordant], ['Discordant', discordant], ['A wins', aWins], ['B wins', bWins]];
  byId('pair-counts').replaceChildren(...counts.map(([label, value]) => {
    const item = element('div');
    item.append(element('dt', label), element('dd', number.format(value)));
    return item;
  }));

  const lookLabel = rows.length === 1 ? 'look was' : 'looks were';
  const horizonNote = monitored < horizon
    ? `The planned horizon of ${number.format(horizon)} discordant pairs has not been reached.`
    : `Monitoring stops at ${number.format(horizon)} discordant pairs.`;
  const monitoredSplit = discordant > monitored
    ? ` Through the planned horizon: ${number.format(monitoredAWins)} A wins and ${number.format(monitoredBWins)} B wins.`
    : '';
  byId('replay-schedule').textContent = `${number.format(rows.length)} of ${number.format(currentAudit.looks.length)} scheduled ${lookLabel} observed. ${horizonNote}${monitoredSplit}`;
  const rejectionCount = Object.values(firstCrossings).filter(Boolean).length;
  byId('replay-summary').textContent = `Replay of ${source} observed ${number.format(monitored)} of ${number.format(horizon)} planned discordant pairs and ${number.format(rows.length)} of ${number.format(currentAudit.looks.length)} scheduled looks. ${rejectionCount} of ${policyKeys.length} rules rejected.`;

  byId('crossing-cards').replaceChildren(...policyKeys.map((key) => {
    const card = element('article', '', 'crossing-card');
    card.dataset.policy = key;
    const crossing = firstCrossings[key];
    card.append(
      element('h3', POLICY_LABELS[key]),
      element('p', crossingDescription(crossing, key, rows.length, monitored === horizon)),
    );
    if (crossing) {
      const index = currentAudit.looks.indexOf(crossing.n);
      const { lower, upper } = currentAudit.policies[key].rows[index];
      const evidence = `${number.format(crossing.aWins)} A wins · cutoff ${formatCutoffs(lower, upper)}`;
      const link = element('a', `View look ${number.format(crossing.n)}`, 'crossing-look');
      const rowId = `replay-look-${crossing.n}`;
      link.href = `#${rowId}`;
      link.addEventListener('click', event => {
        event.preventDefault();
        byId('replay-details').open = true;
        pageIndex = Math.floor(index / PAGE_SIZE);
        showReplayPage();
        const row = byId(rowId);
        row.scrollIntoView({ block: 'nearest', inline: 'nearest' });
        row.focus({ preventScroll: true });
      });
      card.append(element('p', evidence, 'crossing-evidence'), link);
    }
    return card;
  }));
  showReplayPage();
}

function showReplayPage() {
  const { firstCrossings, rows } = currentReplay;
  const first = pageIndex * PAGE_SIZE;
  const last = Math.min(first + PAGE_SIZE, rows.length);
  const body = byId('replay-rows');
  const displayRows = rows.slice(first, last).map(({ n, pairIndex, aWins, pValue, logEValue }, displayIndex) => {
    const crossingIndex = first + displayIndex;
    const crossed = policyKeys.filter(key => firstCrossings[key]?.n === n).map(key => {
      const { lower, upper } = currentAudit.policies[key].rows[crossingIndex];
      return `${POLICY_LABELS[key]} (A wins ${formatCutoffs(lower, upper)})`;
    });
    const cells = [
      number.format(n), number.format(pairIndex), number.format(aWins),
      formatStatistic(pValue), formatStatistic(Math.exp(logEValue)),
      crossed.join('; ') || 'None',
    ];
    const row = element('tr');
    row.id = `replay-look-${n}`;
    row.tabIndex = -1;
    row.append(...cells.map((value) => element('td', value)));
    return row;
  });
  if (displayRows.length === 0) {
    const empty = element('td', 'No scheduled looks have been observed.');
    empty.colSpan = 6;
    const row = element('tr');
    row.append(empty);
    displayRows.push(row);
  }
  body.replaceChildren(...displayRows);
  byId('previous-page').disabled = pageIndex === 0;
  byId('next-page').disabled = last === rows.length;
  byId('page-summary').textContent = rows.length ? `${number.format(first + 1)}-${number.format(last)} of ${number.format(rows.length)}` : 'No looks';
}

function syncForm(config) {
  byId('horizon').value = String(config.horizon);
  byId('stride').value = String(config.stride);
  byId('alpha').value = scaleDecimal(config.alpha, 2);
  byId('alternative').value = scaleDecimal(config.alternative, 2);
}

function formatAppliedPercent(value) {
  return `${scaleDecimal(value, 2)}%`;
}

function parseAlpha(value) {
  const alpha = scaleDecimal(value, -2);
  // Normalized positive fractions with the same "0." prefix sort by decimal value.
  if (!alpha.startsWith('0.') || alpha < '0.01' || alpha > '0.2') {
    throw new RangeError('The false-positive target must be from 1 to 20 percent.');
  }
  return alpha;
}

function readDesignInput(id, parse) {
  const field = byId(id);
  try {
    return parse(field.value.trim());
  } catch (error) {
    error.field = field;
    throw error;
  }
}

function designFromInputs() {
  return {
    horizon: readDesignInput('horizon', value => parseWholeNumber(value, 'Horizon')),
    stride: readDesignInput('stride', value => parseWholeNumber(value, 'Look stride')),
    alpha: readDesignInput('alpha', parseAlpha),
    alternative: readDesignInput('alternative', value => parseAlternativeDecimal(value, -2)),
  };
}

function clearDesignError() {
  if (invalidDesignInput) {
    invalidDesignInput.removeAttribute('aria-invalid');
    invalidDesignInput.setAttribute('aria-describedby', `${invalidDesignInput.id}-range`);
    invalidDesignInput = undefined;
  }
  showError('design-error', null);
}

function runDesign(event) {
  event.preventDefault();
  if (analysisPending) return;
  clearDesignError();
  try {
    updateAnalysis('design', designFromInputs(), activeCsv, source);
  } catch (error) {
    showError('design-error', error);
    if (error.field) {
      invalidDesignInput = error.field;
      invalidDesignInput.setAttribute('aria-invalid', 'true');
      invalidDesignInput.setAttribute('aria-describedby', `${invalidDesignInput.id}-range design-error`);
      invalidDesignInput.focus();
    }
  }
}

function requestAnalysis(config, csv) {
  const instance = worker ??= new Worker(new URL('./audit-worker.mjs', import.meta.url), { type: 'module' });
  const id = ++analysisId;
  return new Promise((resolve, reject) => {
    const clearRequest = () => {
      window.clearTimeout(timeout);
      instance.removeEventListener('message', onMessage);
      instance.removeEventListener('error', onError);
      instance.removeEventListener('messageerror', onMessageError);
    };
    const fail = (message) => {
      clearRequest();
      instance.terminate();
      worker = undefined;
      reject(new Error(message));
    };
    const onMessage = ({ data }) => {
      if (data?.id !== id) return;
      clearRequest();
      if (data.error) reject(new Error(data.error));
      else resolve(data);
    };
    const onError = (event) => {
      event.preventDefault();
      fail('The audit worker stopped. Try again.');
    };
    const onMessageError = () => fail('The audit worker returned an unreadable reply. Try again.');
    const timeout = window.setTimeout(() => fail('The audit worker did not respond in time. Try again.'), ANALYSIS_TIMEOUT_MS);
    instance.addEventListener('message', onMessage);
    instance.addEventListener('error', onError);
    instance.addEventListener('messageerror', onMessageError);
    const request = config ? { config } : { appliedAudit: currentAudit };
    try {
      instance.postMessage({ id, csv, ...request });
    } catch {
      fail('Could not send the request to the audit worker. Try again.');
    }
  });
}

function setAnalysisPending(scope, pending) {
  analysisPending = pending;
  for (const button of analysisButtons) button.disabled = pending;
  if (scope === 'preset') {
    for (const field of designForm.querySelectorAll('input')) field.disabled = pending;
  }
  const status = byId(scope === 'preset' ? 'replay-progress' : `${scope}-progress`);
  const message = scope === 'preset' ? 'Loading crossing example…'
    : scope === 'design' ? 'Calculating audit…' : 'Calculating replay…';
  status.textContent = pending ? message : '';
}

async function readCrossingCsv() {
  try {
    const response = await fetch(new URL('./replay-pairs.csv', import.meta.url), {
      mode: 'same-origin',
      signal: AbortSignal.timeout(ANALYSIS_TIMEOUT_MS),
    });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    return await response.text();
  } catch (error) {
    throw new Error('The crossing example could not be loaded. Try again.', { cause: error });
  }
}

async function updateAnalysis(scope, config, input, nextSource) {
  if (analysisPending) return;
  const preset = scope === 'preset';
  const errorId = preset ? 'replay-error' : `${scope}-error`;
  showError(errorId, null);
  setAnalysisPending(scope, true);
  try {
    if (input instanceof File && input.size > MAX_CSV_BYTES) {
      throw new RangeError('The CSV exceeds 4 MiB. Save only the a,b outcome columns or use a shorter sequence.');
    }
    let csv = input;
    if (preset) csv = await readCrossingCsv();
    else if (input instanceof File) csv = await input.text();
    const { audit: result, observed } = await requestAnalysis(config, csv);
    activeCsv = csv;
    source = nextSource;
    if (preset) {
      clearDesignError();
      syncForm(result.config);
    }
    if (result) showAudit(result);
    showReplay(observed);
  } catch (error) {
    showError(errorId, error);
  } finally {
    setAnalysisPending(scope, false);
  }
}

function readFile() {
  const file = fileInput.files[0];
  fileInput.value = '';
  if (file) updateAnalysis('replay', null, file, file.name);
}

function loadDemo() {
  updateAnalysis('replay', null, null, 'Synthetic example');
}

function loadCrossingExample() {
  updateAnalysis('preset', CROSSING_DESIGN, null, 'Crossing example');
}

function downloadCsv(text, filename) {
  const blob = new Blob([text], { type: 'text/csv;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const link = element('a');
  link.href = url;
  link.download = filename;
  document.body.append(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function inspectPointer(event) {
  if (!plot) return;
  const desired = ((event.offsetX - plot.left) / (plot.right - plot.left)) * plot.horizon;
  const nearest = currentAudit.looks.reduce((best, look, index, looks) => {
    return Math.abs(look - desired) < Math.abs(looks[best] - desired) ? index : best;
  }, 0);
  if (nearest !== selectedIndex) updateInspection(nearest);
}

createLegend();
for (const label of document.querySelectorAll('.metric-label')) {
  label.textContent = POLICY_LABELS[label.parentElement.dataset.policy];
}
syncForm(DEFAULT_CONFIG);
byId('csv-help').append(` Up to ${number.format(MAX_PAIRS)} pairs and 4 MiB.`);
showAudit(audit(DEFAULT_CONFIG));
showReplay(replay(demoPairs(), currentAudit));

designForm.addEventListener('submit', runDesign);
designForm.addEventListener('input', event => {
  if (!invalidDesignInput || event.target === invalidDesignInput) clearDesignError();
  describeDesign();
});
slider.addEventListener('input', () => updateInspection(Number(slider.value)));
for (const button of document.querySelectorAll('[name="scenario"]')) {
  button.addEventListener('change', () => {
    if (!button.checked) return;
    scenario = button.value;
    describeScenario();
    updateInspection(selectedIndex);
  });
}
chart.addEventListener('pointerdown', inspectPointer);
chart.addEventListener('pointermove', (event) => {
  if (event.pointerType === 'mouse') inspectPointer(event);
});
new ResizeObserver(drawChart).observe(chart);
byId('select-csv').addEventListener('click', () => fileInput.click());
fileInput.addEventListener('change', readFile);
byId('demo-button').addEventListener('click', loadDemo);
byId('crossing-example-button').addEventListener('click', loadCrossingExample);
byId('export-button').addEventListener('click', () => downloadCsv(auditCsv(currentAudit), 'crosslook-audit.csv'));
byId('replay-export-button').addEventListener('click', () => downloadCsv(replayCsv(currentAudit, currentReplay), 'crosslook-replay.csv'));
byId('previous-page').addEventListener('click', () => {
  pageIndex -= 1;
  showReplayPage();
});
byId('next-page').addEventListener('click', () => {
  pageIndex += 1;
  showReplayPage();
});
