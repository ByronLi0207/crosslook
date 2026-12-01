import {
  alternativeWeightNotice, audit, auditCsv, DEFAULT_CONFIG, demoPairs, formatProbability,
  MAX_PAIRS, noCrossingStatus, parseAlternativeDecimal, parseWholeNumber, POLICY_LABELS,
  replay, replayCsv, scaleDecimal,
} from './engine.mjs';
import { renderChart } from './chart.mjs';

const policyKeys = ['naive', ...Object.keys(POLICY_LABELS).filter(key => key !== 'naive')];
const number = new Intl.NumberFormat('en-US');
const statistic = new Intl.NumberFormat('en-US', { maximumSignificantDigits: 6 });
const PAGE_SIZE = 12;
const MAX_CSV_BYTES = 4 * 1024 * 1024;
const ANALYSIS_TIMEOUT_MS = 15_000;
const CROSSING_DESIGN = { ...DEFAULT_CONFIG, horizon: 10, stride: 2 };

const byId = (id) => document.getElementById(id);
const designForm = byId('design-form');
const designFields = [...designForm.querySelectorAll('input')];
const slider = byId('look-slider');
const chartJump = byId('chart-jump');
const replayJump = byId('replay-jump');
const undoButton = byId('undo-preset');
const chart = byId('risk-chart');
const fileInput = byId('csv-input');
const legendRows = byId('chart-legend-rows');
const legendCells = {};
const analysisButtons = [
  designForm.querySelector('button[type="submit"]'), byId('select-csv'),
  byId('demo-button'), byId('crossing-example-button'), byId('restore-synthetic-button'), undoButton,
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
let undoState;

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
    const total = element('span');
    total.dataset.lookPower = key;
    const directions = element('div', undefined, 'power-directions');
    const aWins = element('span');
    const bWins = element('span');
    aWins.dataset.lookPowerA = key;
    bWins.dataset.lookPowerB = key;
    const favorA = element('span', 'A-favoring ');
    const favorB = element('span', 'B-favoring ');
    favorA.append(aWins);
    favorB.append(bWins);
    directions.append(favorA, favorB);
    power.append(total, directions);
    const cutoff = element('td');
    cutoff.dataset.lookCutoff = key;
    legendCells[key] = { risk, power, total, aWins, bWins, cutoff };
    row.append(heading, risk, power, cutoff);
    legendRows.append(row);
  }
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
  chartJump.value = String(look);
  clearLookError(chartJump);
  byId('look-number').textContent = number.format(look);
  byId('selected-look-caption').textContent = `Cumulative probabilities at selected look (${number.format(look)} discordant pairs)`;
  const readout = [];
  for (const key of policyKeys) {
    const { nullCumulative, nullEndpoint, altCumulative, altCumulativeA, altCumulativeB, altEndpoints, lower, upper } = currentAudit.policies[key].rows[index];
    const { risk, total, aWins, bWins, cutoff } = legendCells[key];
    risk.textContent = formatProbability(nullCumulative, nullEndpoint);
    total.textContent = formatProbability(altCumulative, altEndpoints.total);
    aWins.textContent = formatProbability(altCumulativeA, altEndpoints.a);
    bWins.textContent = formatProbability(altCumulativeB, altEndpoints.b);
    cutoff.textContent = lower === null ? 'No rejection boundary' : formatCutoffs(lower, upper);
    readout.push(`${POLICY_LABELS[key]} ${scenario === 'null' ? risk.textContent : total.textContent}`);
  }
  byId('chart-summary').textContent = `Through ${number.format(look)} discordant pairs under the ${scenario === 'null' ? 'null' : 'alternative'}, ${readout.join(', ')}.`;
  drawChart();
}

function drawChart() {
  if (currentAudit) plot = renderChart(chart, { audit: currentAudit, scenario, selectedIndex });
}

function showAudit(result, inspection = result.looks.length - 1) {
  currentAudit = result;
  describeScenario();
  for (const key of policyKeys) {
    const { nullRisk, nullEndpoint } = result.policies[key];
    document.querySelector(`[data-metric="${key}"]`).textContent = formatProbability(nullRisk, nullEndpoint);
  }
  slider.max = String(result.looks.length - 1);
  slider.disabled = result.looks.length === 1;
  chartJump.min = String(result.looks[0]);
  chartJump.max = String(result.looks.at(-1));
  updateInspection(inspection);
  describeDesign();
  const { horizon, stride, alpha, alternative } = result.config;
  const horizonUnit = horizon === 1 ? 'pair' : 'pairs';
  byId('metrics-title').textContent = `False-positive risk under the null through ${number.format(horizon)} discordant ${horizonUnit}`;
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
  if (crossing) return `First rejection · Discordance ${number.format(crossing.n)} (data pair ${number.format(crossing.pairIndex)})`;
  return noCrossingStatus(policy, observedLooks, reachedHorizon);
}

function formatCutoffs(lower, upper) {
  return `≤ ${number.format(lower)} or ≥ ${number.format(upper)}`;
}

function showReplay(observed, page = 0) {
  currentReplay = observed;
  pageIndex = page;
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
    ? `Replay window contains ${number.format(monitored)} of ${number.format(horizon)} planned discordant pairs.`
    : `Replay window ends at ${number.format(horizon)} discordant pairs.`;
  const monitoredSplit = discordant > monitored
    ? ` Within the window, there were ${number.format(monitoredAWins)} A wins and ${number.format(monitoredBWins)} B wins.`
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
        inspectReplayLook(index);
      });
      card.append(element('p', evidence, 'crossing-evidence'), link);
    }
    return card;
  }));
  replayJump.disabled = rows.length === 0;
  replayJump.form.querySelector('button').disabled = replayJump.disabled;
  replayJump.min = String(rows[0]?.n ?? 1);
  replayJump.max = String(rows.at(-1)?.n ?? 1);
  showReplayPage();
}

function inspectReplayLook(index) {
  const { n } = currentReplay.rows[index];
  byId('replay-details').open = true;
  pageIndex = Math.floor(index / PAGE_SIZE);
  showReplayPage();
  replayJump.value = String(n);
  const row = byId(`replay-look-${n}`);
  row.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  row.focus({ preventScroll: true });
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
  replayJump.value = rows[first]?.n ?? '';
  clearLookError(replayJump);
}

function clearLookError(input) {
  if (!input.hasAttribute('aria-invalid')) return;
  input.removeAttribute('aria-invalid');
  showError(`${input.id}-error`, null);
}

function attachLookJump(input, getLooks, inspect, kind) {
  input.addEventListener('input', () => clearLookError(input));
  input.form.addEventListener('submit', event => {
    event.preventDefault();
    const looks = getLooks();
    const desired = input.valueAsNumber;
    const index = looks.indexOf(desired);
    if (index >= 0) {
      inspect(index);
      return;
    }
    if (looks.length === 0) return;
    const nearby = looks.find(look => look >= desired) ?? looks.at(-1);
    const suggestion = Number.isFinite(desired) ? ` Try ${number.format(nearby)}.` : '';
    const message = `Enter the number of discordant pairs at ${kind} look.${suggestion}`;
    input.setAttribute('aria-invalid', 'true');
    showError(`${input.id}-error`, { message });
    input.focus();
  });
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

function showDesignError(error, focus = true) {
  showError('design-error', error);
  if (!error.field) return;
  invalidDesignInput = error.field;
  invalidDesignInput.setAttribute('aria-invalid', 'true');
  invalidDesignInput.setAttribute('aria-describedby', `${invalidDesignInput.id}-range design-error`);
  if (focus) invalidDesignInput.focus();
}

function runDesign(event) {
  event.preventDefault();
  if (analysisPending) return;
  clearDesignError();
  try {
    updateAnalysis('design', designFromInputs(), activeCsv, source);
  } catch (error) {
    showDesignError(error);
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

function setAnalysisPending(scope, pending, nextSource) {
  analysisPending = pending;
  for (const button of analysisButtons) button.disabled = pending;
  if (scope === 'preset') {
    for (const field of designFields) field.disabled = pending;
  }
  const status = byId(scope === 'preset' ? 'replay-progress' : `${scope}-progress`);
  const message = scope === 'preset' ? `Loading ${nextSource.toLowerCase()}…`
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

async function updateAnalysis(scope, config, input, nextSource, presetButton) {
  if (analysisPending) return;
  const preset = scope === 'preset';
  const errorId = preset ? 'replay-error' : `${scope}-error`;
  showError(errorId, null);
  setAnalysisPending(scope, true, nextSource);
  try {
    if (input instanceof File && input.size > MAX_CSV_BYTES) {
      throw new RangeError('The CSV exceeds 4 MiB. Save only the a,b outcome columns or use a shorter sequence.');
    }
    let csv = input;
    if (typeof input === 'function') csv = await input();
    else if (input instanceof File) csv = await input.text();
    const { audit: result, observed } = await requestAnalysis(config, csv);
    undoState = preset ? {
      audit: currentAudit, replay: currentReplay, csv: activeCsv, source, selectedIndex, pageIndex,
      draft: designFields.map(field => field.value), presetButton,
      error: { message: byId('design-error').textContent, field: invalidDesignInput },
    } : undefined;
    undoButton.hidden = !undoState;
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
    setAnalysisPending(scope, false, nextSource);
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

function loadCrossingExample(event) {
  updateAnalysis('preset', CROSSING_DESIGN, readCrossingCsv, 'Crossing example', event.currentTarget);
}

function restoreSyntheticExample(event) {
  updateAnalysis('preset', DEFAULT_CONFIG, null, 'Synthetic example', event.currentTarget);
}

function undoPreset() {
  if (analysisPending || !undoState) return;
  const previous = undoState;
  undoState = undefined;
  previous.presetButton.focus();
  undoButton.hidden = true;
  activeCsv = previous.csv;
  source = previous.source;
  clearDesignError();
  showError('replay-error', null);
  designFields.forEach((field, index) => { field.value = previous.draft[index]; });
  if (previous.error.message) showDesignError(previous.error, false);
  showAudit(previous.audit, previous.selectedIndex);
  showReplay(previous.replay, previous.pageIndex);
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
attachLookJump(chartJump, () => currentAudit.looks, updateInspection, 'a scheduled');
attachLookJump(replayJump, () => currentReplay.rows.map(row => row.n), inspectReplayLook, 'an observed');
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
  if (event.pointerType === 'mouse' && document.activeElement !== chartJump) inspectPointer(event);
});
new ResizeObserver(drawChart).observe(chart);
byId('select-csv').addEventListener('click', () => fileInput.click());
fileInput.addEventListener('change', readFile);
byId('demo-button').addEventListener('click', loadDemo);
byId('crossing-example-button').addEventListener('click', loadCrossingExample);
byId('restore-synthetic-button').addEventListener('click', restoreSyntheticExample);
undoButton.addEventListener('click', undoPreset);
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
