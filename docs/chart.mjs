import { scaleDecimal } from './engine.mjs';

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

const number = new Intl.NumberFormat('en-US');
const axisPercent = new Intl.NumberFormat('en-US', { style: 'percent', maximumFractionDigits: 2 });

function yAxis(audit, scenario) {
  const values = Object.values(audit.policies);
  const max = scenario === 'null'
    ? Math.max(Number(audit.config.alpha), ...values.map((policy) => policy.nullRisk))
    : Math.max(0.05, ...values.map((policy) => policy.power));
  const steps = [0.01, 0.02, 0.025, 0.05, 0.1, 0.2, 0.25];
  const step = steps.find((value) => value >= max / 5) ?? steps.at(-1);
  return { step, top: Math.min(1, Math.ceil(max / step + 1e-9) * step) };
}

export function renderChart(chart, { audit, scenario, selectedIndex }) {
  const width = chart.clientWidth;
  const height = chart.clientHeight;
  const context = chart.getContext('2d');
  if (!context || !width || !height) return;

  const scale = window.devicePixelRatio || 1;
  const pixelWidth = Math.round(width * scale);
  const pixelHeight = Math.round(height * scale);
  if (chart.width !== pixelWidth || chart.height !== pixelHeight) {
    chart.width = pixelWidth;
    chart.height = pixelHeight;
  }
  context.setTransform(scale, 0, 0, scale, 0, 0);
  context.clearRect(0, 0, width, height);

  const { horizon, alpha } = audit.config;
  const { step, top } = yAxis(audit, scenario);
  const left = 43;
  const right = width - 19;
  const ceiling = 12;
  const floor = height - 41;
  const x = (look) => left + look / horizon * (right - left);
  const y = (value) => floor - value / top * (floor - ceiling);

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
    const exactLabel = `${scaleDecimal(alpha, 2)}% target`;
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
    const rows = audit.policies[key].rows;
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

  const selectedX = x(audit.looks[selectedIndex]);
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
    const row = audit.policies[key].rows[selectedIndex];
    const probability = scenario === 'null' ? row.nullCumulative : row.altCumulative;
    context.arc(selectedX, y(probability), key === 'naive' ? 4 : 3.5, 0, 2 * Math.PI);
    context.fillStyle = policyColors[key];
    context.fill();
    context.strokeStyle = '#fffef9';
    context.stroke();
  }
  return { left, right, horizon };
}
