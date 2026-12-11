import {
  alternativeWeightNotice, audit, auditCsv, decodeCsvBytes, DEFAULT_CONFIG, demoPairs, DuplicateCaseIdError, formatPairColumns,
  formatProbability, MAX_PAIRS, noCrossingStatus, POLICY_LABELS,
  replay, replayCsv, scaleDecimal,
} from './engine.mjs';
import { AnalysisState, parseDesignDraft } from './analysis-state.mjs';
import { renderChart } from './chart.mjs';

const policyKeys = ['naive', ...Object.keys(POLICY_LABELS).filter(key => key !== 'naive')];
const number = new Intl.NumberFormat('en-US');
const statistic = new Intl.NumberFormat('en-US', { maximumSignificantDigits: 6 });
const percent = new Intl.NumberFormat('en-US', { style: 'percent', maximumFractionDigits: 2 });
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
const exampleButton = byId('crossing-example-button');
const undoButton = byId('undo-example');
const chart = byId('risk-chart');
const fileInput = byId('csv-input');
const legendRows = byId('chart-legend-rows');
const legendCells = {};
const analysisButtons = [
  designForm.querySelector('button[type="submit"]'), byId('select-csv'),
  exampleButton, undoButton,
];

const initialAudit = audit(DEFAULT_CONFIG);
const analysis = new AnalysisState(initialAudit, replay(demoPairs(), initialAudit));
let scenario = 'null';
let plot;
let analysisPending = false;
let worker;
let analysisId = 0;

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
    const riskValue = element('span');
    riskValue.dataset.lookRisk = key;
    const warning = element('span', 'Above target', 'ceiling-warning');
    warning.dataset.lookCeiling = key;
    warning.hidden = true;
    risk.append(riskValue, warning);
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
    legendCells[key] = { risk, riskValue, warning, power, total, aWins, bWins, cutoff };
    row.append(heading, risk, power, cutoff);
    legendRows.append(row);
  }
}

function describeScenario() {
  const { alpha, alternative } = analysis.current.audit.config;
  byId('chart-description').textContent = scenario === 'null'
    ? `Cumulative false-positive risk when A and B are equally likely to win. The target is ${formatAppliedPercent(alpha)}.`
    : `Power counts rejection in either direction when A wins ${formatAppliedPercent(alternative)} of discordant pairs.`;
  for (const [key, { risk, power }] of Object.entries(legendCells)) {
    const [active, inactive] = scenario === 'null' ? [risk, power] : [power, risk];
    active.dataset.legendValue = key;
    delete inactive.dataset.legendValue;
  }
}

function updateInspection(index) {
  analysis.current.selectedIndex = index;
  const { looks, policies } = analysis.current.audit;
  const look = looks[index];
  slider.value = String(index);
  slider.setAttribute('aria-valuetext', `${number.format(look)} discordant pairs`);
  chartJump.value = String(look);
  clearLookError(chartJump);
  byId('look-number').textContent = number.format(look);
  byId('selected-look-caption').textContent = `Cumulative probabilities at selected look (${number.format(look)} discordant pairs)`;
  const readout = [];
  for (const key of policyKeys) {
    const { nullCumulative, nullEndpoint, fitsCeiling, altCumulative, altCumulativeA, altCumulativeB, altEndpoints, lower, upper } = policies[key].rows[index];
    const { riskValue, warning, total, aWins, bWins, cutoff } = legendCells[key];
    riskValue.textContent = formatProbability(nullCumulative, nullEndpoint);
    warning.hidden = fitsCeiling;
    total.textContent = formatProbability(altCumulative, altEndpoints.total);
    aWins.textContent = formatProbability(altCumulativeA, altEndpoints.a);
    bWins.textContent = formatProbability(altCumulativeB, altEndpoints.b);
    cutoff.textContent = lower === null ? 'No rejection boundary' : formatCutoffs(lower, upper);
    const value = scenario === 'null' ? riskValue.textContent : total.textContent;
    readout.push(`${POLICY_LABELS[key]} ${value}${fitsCeiling ? '' : ' (null risk above target)'}`);
  }
  byId('chart-summary').textContent = `Through ${number.format(look)} discordant pairs under the ${scenario === 'null' ? 'null' : 'alternative'}, ${readout.join(', ')}.`;
  drawChart();
}

function drawChart() {
  const { audit, selectedIndex } = analysis.current;
  plot = renderChart(chart, { audit, scenario, selectedIndex });
}

function showAudit() {
  const { audit: result, selectedIndex } = analysis.current;
  describeScenario();
  for (const key of policyKeys) {
    const { nullRisk, nullEndpoint, fitsCeiling } = result.policies[key];
    document.querySelector(`[data-metric="${key}"]`).textContent = formatProbability(nullRisk, nullEndpoint);
    document.querySelector(`[data-metric-ceiling="${key}"]`).hidden = fitsCeiling;
  }
  slider.max = String(result.looks.length - 1);
  slider.disabled = result.looks.length === 1;
  chartJump.min = String(result.looks[0]);
  chartJump.max = String(result.looks.at(-1));
  updateInspection(selectedIndex);
  describeDesign();
  const { horizon, stride, alpha, alternative } = result.config;
  const horizonUnit = horizon === 1 ? 'pair' : 'pairs';
  byId('metrics-title').textContent = `False-positive risk under the null through ${number.format(horizon)} discordant ${horizonUnit}`;
  byId('alternative-weight-notice').textContent = alternativeWeightNotice(alternative);
  byId('export-design').textContent = `Applied design uses ${number.format(horizon)} discordant pairs, a look stride of ${number.format(stride)}, a ${formatAppliedPercent(alpha)} target and an alternative A win rate of ${formatAppliedPercent(alternative)}.`;
}

function describeDesign() {
  const { audit: result, draft } = analysis.current;
  let edited = true;
  try {
    const parsed = parseDesignDraft(draft);
    edited = parsed.horizon !== result.config.horizon || parsed.stride !== result.config.stride
      || parsed.alpha !== scaleDecimal(result.config.alpha)
      || parsed.alternative !== scaleDecimal(result.config.alternative);
  } catch {
    // An incomplete draft still differs from the applied design.
  }
  const count = number.format(result.looks.length);
  const unit = result.looks.length === 1 ? 'look' : 'looks';
  const summary = byId('design-summary');
  const message = edited
    ? 'Edits pending. Select Calculate design to apply them to the chart, replay and CSV.'
    : `${count} scheduled ${unit} through ${number.format(result.config.horizon)} discordant pairs.`;
  if (summary.textContent !== message) summary.textContent = message;
}

function crossingDescription(crossing, policy, observedLooks, reachedHorizon) {
  if (!crossing) return noCrossingStatus(policy, observedLooks, reachedHorizon);
  const caseLabel = crossing.caseId === undefined ? '' : `, case ID ${crossing.caseId}`;
  return `First rejection · Discordance ${number.format(crossing.n)} (data pair ${number.format(crossing.pairIndex)}${caseLabel})`;
}

function formatCutoffs(lower, upper) {
  return `≤ ${number.format(lower)} or ≥ ${number.format(upper)}`;
}

function showReplay() {
  const { audit, replay, source, columns } = analysis.current;
  const { pairCount, concordant, discordant, aWins, bWins, monitored, monitoredAWins, monitoredBWins, firstCrossings, rows } = replay;
  const horizon = audit.config.horizon;
  byId('source-label').textContent = `Loaded: ${source}`;
  const inputColumns = byId('input-columns');
  inputColumns.textContent = columns ? `Input columns: ${formatPairColumns(columns)}.` : '';
  inputColumns.hidden = columns === undefined;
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
  byId('replay-schedule').textContent = `${number.format(rows.length)} of ${number.format(audit.looks.length)} scheduled ${lookLabel} observed. ${horizonNote}${monitoredSplit}`;
  const rejectionCount = Object.values(firstCrossings).filter(Boolean).length;
  byId('replay-summary').textContent = `Replay of ${source} observed ${number.format(monitored)} of ${number.format(horizon)} planned discordant pairs and ${number.format(rows.length)} of ${number.format(audit.looks.length)} scheduled looks. ${rejectionCount} of ${policyKeys.length} rules rejected.`;

  byId('crossing-cards').replaceChildren(...policyKeys.map((key) => {
    const card = element('article', '', 'crossing-card');
    card.dataset.policy = key;
    const crossing = firstCrossings[key];
    card.append(
      element('h3', POLICY_LABELS[key]),
      element('p', crossingDescription(crossing, key, rows.length, monitored === horizon)),
    );
    if (crossing) {
      const index = audit.looks.indexOf(crossing.n);
      const { lower, upper } = audit.policies[key].rows[index];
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
  const { n } = analysis.current.replay.rows[index];
  byId('replay-details').open = true;
  analysis.current.pageIndex = Math.floor(index / PAGE_SIZE);
  showReplayPage();
  replayJump.value = String(n);
  const row = byId(`replay-look-${n}`);
  row.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  row.focus({ preventScroll: true });
}

function showReplayPage() {
  const { audit, replay, pageIndex } = analysis.current;
  const { firstCrossings, rows } = replay;
  const first = pageIndex * PAGE_SIZE;
  const last = Math.min(first + PAGE_SIZE, rows.length);
  const body = byId('replay-rows');
  const displayRows = rows.slice(first, last).map(({ n, pairIndex, aWins, pValue, eValue }, displayIndex) => {
    const crossingIndex = first + displayIndex;
    const crossed = policyKeys.filter(key => firstCrossings[key]?.n === n).map(key => {
      const { lower, upper } = audit.policies[key].rows[crossingIndex];
      return `${POLICY_LABELS[key]} (A wins ${formatCutoffs(lower, upper)})`;
    });
    const cells = [
      number.format(n), number.format(pairIndex), number.format(aWins),
      formatStatistic(pValue), formatStatistic(eValue),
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

function syncForm() {
  for (const field of designFields) field.value = analysis.current.draft[field.id];
}

function formatAppliedPercent(value) {
  const exact = scaleDecimal(value);
  if (exact.startsWith('0.')) {
    if (exact < '0.0001') return '<0.01%';
    if (exact > '0.9999') return '>99.99%';
  }
  return percent.format(exact);
}

function readDraft() {
  analysis.current.draft = Object.fromEntries(designFields.map(field => [field.id, field.value]));
}

function renderDesignError(focus = false) {
  const previous = designForm.querySelector('[aria-invalid="true"]');
  if (previous) {
    previous.removeAttribute('aria-invalid');
    previous.setAttribute('aria-describedby', `${previous.id}-range`);
  }
  const error = analysis.current.designError;
  showError('design-error', error);
  if (!error?.fieldId) return;
  const field = byId(error.fieldId);
  field.setAttribute('aria-invalid', 'true');
  field.setAttribute('aria-describedby', `${field.id}-range design-error`);
  if (focus) field.focus();
}

function showDesignError(error) {
  analysis.current.designError = error ? { message: error.message, fieldId: error.fieldId } : null;
  renderDesignError(true);
}

function runDesign(event) {
  event.preventDefault();
  if (analysisPending) return;
  showDesignError(null);
  readDraft();
  try {
    const { draft, csv, source, allowDuplicateCaseIds } = analysis.current;
    updateAnalysis('design', parseDesignDraft(draft), csv, source, allowDuplicateCaseIds);
  } catch (error) {
    showDesignError(error);
  }
}

function requestAnalysis(config, csv, allowDuplicateCaseIds) {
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
      if (data.duplicateCaseId) reject(new DuplicateCaseIdError(data.error));
      else if (data.error) reject(new Error(data.error));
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
    const request = config ? { config } : { appliedAudit: analysis.current.audit };
    try {
      instance.postMessage({ id, csv, allowDuplicateCaseIds, ...request });
    } catch {
      fail('Could not send the request to the audit worker. Try again.');
    }
  });
}

function setAnalysisPending(scope, pending) {
  analysisPending = pending;
  for (const button of analysisButtons) button.disabled = pending;
  if (scope === 'example') {
    for (const field of designFields) field.disabled = pending;
  }
  const status = byId(scope === 'design' ? 'design-progress' : 'replay-progress');
  const message = scope === 'example' ? 'Loading crossing example…'
    : scope === 'design' ? 'Calculating design…' : 'Calculating replay…';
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

async function updateAnalysis(scope, config, input, nextSource, allowDuplicateCaseIds = false) {
  if (analysisPending) return;
  const example = scope === 'example';
  const uploaded = input instanceof File;
  const errorId = scope === 'design' ? 'design-error' : 'replay-error';
  if (example) readDraft();
  showError(errorId, null);
  setAnalysisPending(scope, true);
  try {
    const auditUpdated = await analysis.apply(scope, nextSource, async () => {
      if (uploaded && input.size > MAX_CSV_BYTES) {
        throw new RangeError('The CSV exceeds 4 MiB. Keep the outcome columns and any case IDs, or use a shorter sequence.');
      }
      let csv = input;
      if (typeof input === 'function') csv = await input();
      else if (uploaded) csv = decodeCsvBytes(new Uint8Array(await input.arrayBuffer()));
      try {
        const { columns, ...result } = await requestAnalysis(config, csv, allowDuplicateCaseIds);
        return { ...result, csv, allowDuplicateCaseIds, columns: uploaded ? columns : undefined };
      } catch (error) {
        if (!(uploaded && error instanceof DuplicateCaseIdError)) throw error;
        const message = `${input.name}: ${error.message}\n\nReplay with repeated IDs? Each row will count as a separate observation.`;
        if (!window.confirm(message)) throw error;
        const result = await requestAnalysis(config, csv, true);
        return { ...result, csv, allowDuplicateCaseIds: true };
      }
    });
    undoButton.hidden = !analysis.canUndo;
    if (example) {
      renderDesignError();
      syncForm();
    }
    if (auditUpdated) showAudit();
    showReplay();
  } catch (error) {
    if (scope === 'design') showDesignError(error);
    else showError(errorId, uploaded ? new Error(`${input.name}: ${error.message}`) : error);
  } finally {
    setAnalysisPending(scope, false);
  }
}

function readFile() {
  const file = fileInput.files[0];
  fileInput.value = '';
  if (file) updateAnalysis('replay', null, file, file.name);
}

function loadCrossingExample() {
  updateAnalysis('example', CROSSING_DESIGN, readCrossingCsv, 'Crossing example');
}

function undoExample() {
  if (analysisPending || !analysis.canUndo) return;
  analysis.undoExample();
  exampleButton.focus();
  undoButton.hidden = true;
  showError('replay-error', null);
  syncForm();
  renderDesignError();
  showAudit();
  showReplay();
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
  const { audit, selectedIndex } = analysis.current;
  const nearest = audit.looks.reduce((best, look, index, looks) => {
    return Math.abs(look - desired) < Math.abs(looks[best] - desired) ? index : best;
  }, 0);
  if (nearest !== selectedIndex) updateInspection(nearest);
}

createLegend();
for (const label of document.querySelectorAll('.metric-label')) {
  label.textContent = POLICY_LABELS[label.parentElement.dataset.policy];
}
syncForm();
byId('csv-help').append(` Up to ${number.format(MAX_PAIRS)} pairs and 4 MiB.`);
showAudit();
showReplay();

designForm.addEventListener('submit', runDesign);
designForm.addEventListener('input', event => {
  readDraft();
  const invalidField = analysis.current.designError?.fieldId;
  if (!invalidField || event.target.id === invalidField) showDesignError(null);
  describeDesign();
});
slider.addEventListener('input', () => updateInspection(Number(slider.value)));
attachLookJump(chartJump, () => analysis.current.audit.looks, updateInspection, 'a scheduled');
attachLookJump(replayJump, () => analysis.current.replay.rows.map(row => row.n), inspectReplayLook, 'an observed');
for (const button of document.querySelectorAll('[name="scenario"]')) {
  button.addEventListener('change', () => {
    if (!button.checked) return;
    scenario = button.value;
    describeScenario();
    updateInspection(analysis.current.selectedIndex);
  });
}
chart.addEventListener('pointerdown', inspectPointer);
chart.addEventListener('pointermove', (event) => {
  if (event.pointerType === 'mouse' && document.activeElement !== chartJump) inspectPointer(event);
});
new ResizeObserver(drawChart).observe(chart);
byId('select-csv').addEventListener('click', () => fileInput.click());
fileInput.addEventListener('change', readFile);
exampleButton.addEventListener('click', loadCrossingExample);
undoButton.addEventListener('click', undoExample);
byId('export-button').addEventListener('click', () => downloadCsv(auditCsv(analysis.current.audit), 'crosslook-audit.csv'));
byId('replay-export-button').addEventListener('click', () => {
  const { audit, replay } = analysis.current;
  downloadCsv(replayCsv(audit, replay), 'crosslook-replay.csv');
});
byId('previous-page').addEventListener('click', () => {
  analysis.current.pageIndex -= 1;
  showReplayPage();
});
byId('next-page').addEventListener('click', () => {
  analysis.current.pageIndex += 1;
  showReplayPage();
});
