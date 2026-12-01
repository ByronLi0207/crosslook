import { audit, auditCsv, formatProbability, POLICY_LABELS } from '../docs/engine.mjs';

const pilotDiscordance = 0.4;
const pairedLift = 0.08;
const totalCaseCap = 250;
const horizon = 100;
const alpha = 0.05;
const q = (1 + pairedLift / pilotDiscordance) / 2;

const [header, ...lines] = auditCsv(audit({ horizon, stride: 1, alpha, alternative: q }))
  .trimEnd()
  .split('\n');
const fields = header.split(',');
const exportRows = lines.map(line => {
  const values = line.split(',');
  return Object.fromEntries(fields.map((field, index) => [field, values[index]]));
});

// Independent case indicators give a binomial discordance count at the cap.
const mass = new Float64Array(totalCaseCap + 1);
mass[0] = (1 - pilotDiscordance) ** totalCaseCap;
for (let n = 1; n <= totalCaseCap; n++) {
  mass[n] = mass[n - 1] * (totalCaseCap - n + 1) / n * pilotDiscordance / (1 - pilotDiscordance);
}
const reach = new Float64Array(totalCaseCap + 2);
for (let n = totalCaseCap; n >= 0; n--) reach[n] = reach[n + 1] + mass[n];

const results = Object.entries(POLICY_LABELS).map(([policy, label]) => {
  const rows = exportRows.filter(row => row.policy === policy);
  const last = rows.at(-1);
  const risk = Number(last.null_cumulative);
  const power = Number(last.alt_cumulative);
  const expected = rows.reduce((sum, row) => sum + Number(row.discordances) * Number(row.alt_first),
    horizon * (1 - power));
  const cappedPower = rows.reduce((sum, row) => sum + Number(row.alt_first) * reach[Number(row.discordances)], 0);
  return {
    Rule: label,
    'Null risk': formatProbability(risk),
    'Fits ceiling': risk <= alpha ? 'Yes' : 'No',
    'Power through horizon': formatProbability(power),
    'Expected discordances': expected.toFixed(2),
    'Power by case cap': formatProbability(cappedPower),
  };
});

console.log(`Pilot discordance ${formatProbability(pilotDiscordance)}, paired lift ${formatProbability(pairedLift)}, q=${q.toFixed(2)}.`);
console.log(`Horizon ${horizon}, case cap ${totalCaseCap}, null-risk ceiling ${formatProbability(alpha)}.`);
console.log(`Chance of reaching the horizon by the case cap: ${formatProbability(reach[horizon])}.`);
console.table(results);
