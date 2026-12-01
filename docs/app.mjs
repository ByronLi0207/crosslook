import { audit, auditCsv, DEFAULT_CONFIG, demoPairs, MAX_PAIRS, parsePairsCsv, replay } from './engine.mjs';

const policyLabels = {
  naive: 'Repeated peeking',
  fixed: 'Final look only',
  spending: 'Alpha spending',
  anytime: 'Anytime-valid',
};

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
const policyKeys = Object.keys(policyLabels);
const number = new Intl.NumberFormat('en-US');
const percent = new Intl.NumberFormat('en-US', { style: 'percent', maximumFractionDigits: 2, minimumFractionDigits: 2 });
const axisPercent = new Intl.NumberFormat('en-US', { style: 'percent', maximumFractionDigits: 2 });
const statistic = new Intl.NumberFormat('en-US', { maximumSignificantDigits: 6 });
const PAGE_SIZE = 12;
const MAX_CSV_BYTES = 4 * 1024 * 1024;

const byId = (id) => document.getElementById(id);
const designForm = byId('design-form');
const slider = byId('look-slider');
const chart = byId('risk-chart');
const context = chart.getContext('2d');
const fileInput = byId('csv-input');
const legend = byId('chart-legend');

let currentAudit;
let currentReplay;
let selectedIndex = 0;
let scenario = 'null';
let plot;
let pairs = demoPairs();
let source = 'Synthetic example';
let pageIndex = 0;
let fileRequest = 0;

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

function probability(value) {
  if (value > 0 && value < 0.0001) return '<0.01%';
  if (value < 1 && value > 0.9999) return '>99.99%';
  return percent.format(value);
}

function formatStatistic(value) {
  return value !== 0 && (value < 0.0001 || value >= 10000)
    ? value.toExponential(5)
    : statistic.format(value);
}

function createLegend() {
  for (const key of policyKeys) {
    const item = element('li');
    item.dataset.policy = key;
    const line = element('span', '', 'legend-line');
    line.setAttribute('aria-hidden', 'true');
    const value = element('strong', '');
    value.dataset.legendValue = key;
    item.append(line, element('span', policyLabels[key], 'legend-label'), value);
    legend.append(item);
  }
}

function selectedProbability(key) {
  const row = currentAudit.policies[key].rows[selectedIndex];
  return scenario === 'null' ? row.nullCumulative : row.altCumulative;
}

function describeScenario() {
  byId('chart-description').textContent = scenario === 'null'
    ? 'Cumulative false-positive risk when A and B are equally likely to win.'
    : `Cumulative rejection probability when A wins ${formatAppliedPercent(currentAudit.config.alternative)} of discordant pairs. Power is computed in binary64. The rules attain different false-positive rates.`;
}

function updateInspection(index) {
  selectedIndex = index;
  const look = currentAudit.looks[index];
  slider.value = String(index);
  slider.setAttribute('aria-valuetext', `${number.format(look)} discordant pairs`);
  byId('look-number').textContent = number.format(look);
  const readout = [];
  for (const key of policyKeys) {
    const value = probability(selectedProbability(key));
    legend.querySelector(`[data-legend-value="${key}"]`).textContent = value;
    readout.push(`${policyLabels[key]} ${value}`);
  }
  byId('chart-summary').textContent = `Through ${number.format(look)} discordant pairs under the ${scenario === 'null' ? 'null' : 'alternative'}, ${readout.join(', ')}.`;
  drawChart();
}

function yAxis() {
  const values = Object.values(currentAudit.policies);
  const max = scenario === 'null'
    ? Math.max(currentAudit.config.alpha, ...values.map((policy) => policy.nullRisk))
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
    const targetY = y(alpha);
    context.strokeStyle = '#8e7751';
    context.setLineDash([3, 4]);
    context.beginPath();
    context.moveTo(left, targetY);
    context.lineTo(right, targetY);
    context.stroke();
    context.setLineDash([]);
    const label = `${formatAppliedPercent(alpha)} target`;
    const labelWidth = context.measureText(label).width;
    context.fillStyle = '#fffef9';
    context.fillRect(left + 5, targetY - 17, labelWidth + 5, 14);
    context.fillStyle = '#775d36';
    context.textAlign = 'left';
    context.fillText(label, left + 7, targetY - 10);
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
    document.querySelector(`[data-metric="${key}"]`).textContent = probability(result.policies[key].nullRisk);
  }
  slider.max = String(result.looks.length - 1);
  slider.disabled = result.looks.length === 1;
  updateInspection(result.looks.length - 1);
  describeDesign();
  const { horizon, stride, alpha, alternative } = result.config;
  byId('export-design').textContent = `Applied design uses ${number.format(horizon)} discordant pairs, a look stride of ${number.format(stride)}, a ${formatAppliedPercent(alpha)} target and a ${formatAppliedPercent(alternative)} alternative A win rate.`;
}

function describeDesign() {
  const result = currentAudit;
  const edited = Object.entries(designFromInputs()).some(([key, value]) => value !== result.config[key]);
  const count = number.format(result.looks.length);
  const unit = result.looks.length === 1 ? 'look' : 'looks';
  const summary = byId('design-summary');
  const message = edited
    ? 'Edits pending. Select Update audit to apply them to the chart, replay and CSV.'
    : `${count} scheduled ${unit} through ${number.format(result.config.horizon)} discordant pairs.`;
  if (summary.textContent !== message) summary.textContent = message;
}

function crossingDescription(crossing, reachedHorizon, finalOnly) {
  if (crossing) return `Look ${number.format(crossing.n)} (pair ${number.format(crossing.pairIndex)})`;
  if (finalOnly && !reachedHorizon) return 'Final look not reached';
  return 'No rejection at observed looks';
}

function showReplay() {
  currentReplay = replay(pairs, currentAudit);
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

  byId('crossing-cards').replaceChildren(...policyKeys.map((key) => {
    const card = element('article', '', 'crossing-card');
    card.dataset.policy = key;
    card.append(
      element('h3', policyLabels[key]),
      element('p', crossingDescription(firstCrossings[key], monitored === horizon, key === 'fixed')),
    );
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
      return `${policyLabels[key]} (A wins ≤ ${lower} or ≥ ${upper})`;
    });
    const cells = [
      number.format(n), number.format(pairIndex), number.format(aWins),
      formatStatistic(pValue), formatStatistic(Math.exp(logEValue)),
      crossed.join('; ') || 'None',
    ];
    const row = element('tr');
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
  byId('alpha').value = String(scaleDecimal(String(config.alpha), 2));
  byId('alternative').value = String(scaleDecimal(String(config.alternative), 2));
}

function scaleDecimal(value, power) {
  const [coefficient, exponent = '0'] = value.split(/[eE]/);
  return Number(`${coefficient}e${Number(exponent) + power}`);
}

function formatAppliedPercent(value) {
  return `${scaleDecimal(String(value), 2)}%`;
}

function designFromInputs() {
  return {
    horizon: byId('horizon').valueAsNumber,
    stride: byId('stride').valueAsNumber,
    alpha: scaleDecimal(byId('alpha').value, -2),
    alternative: scaleDecimal(byId('alternative').value, -2),
  };
}

function runDesign(event) {
  event.preventDefault();
  showError('design-error', null);
  try {
    const result = audit(designFromInputs());
    showAudit(result);
    showReplay();
  } catch (error) {
    showError('design-error', error);
  }
}

async function readFile() {
  const file = fileInput.files[0];
  if (!file) return;

  const request = ++fileRequest;
  showError('replay-error', null);
  try {
    if (file.size > MAX_CSV_BYTES) {
      throw new RangeError('The CSV exceeds 4 MiB. Save only the a,b outcome columns or use a shorter sequence.');
    }
    const content = await file.text();
    if (request !== fileRequest) return;

    const parsed = parsePairsCsv(content);
    pairs = parsed;
    source = file.name;
    showReplay();
  } catch (error) {
    if (request !== fileRequest) return;
    fileInput.value = '';
    showError('replay-error', error);
  }
}

function loadDemo() {
  fileRequest += 1;
  fileInput.value = '';
  showError('replay-error', null);
  pairs = demoPairs();
  source = 'Synthetic example';
  showReplay();
}

function downloadAudit() {
  const blob = new Blob([auditCsv(currentAudit)], { type: 'text/csv;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const link = element('a');
  link.href = url;
  link.download = 'crosslook-audit.csv';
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
syncForm(DEFAULT_CONFIG);
byId('csv-help').append(` Up to ${number.format(MAX_PAIRS)} pairs and 4 MiB.`);
showAudit(audit(DEFAULT_CONFIG));
showReplay();

designForm.addEventListener('submit', runDesign);
designForm.addEventListener('input', () => {
  showError('design-error', null);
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
byId('export-button').addEventListener('click', downloadAudit);
byId('previous-page').addEventListener('click', () => {
  pageIndex -= 1;
  showReplayPage();
});
byId('next-page').addEventListener('click', () => {
  pageIndex += 1;
  showReplayPage();
});
