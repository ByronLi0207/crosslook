import { pathToFileURL } from 'node:url';
import { audit, formatProbability, POLICY_LABELS } from '../docs/engine.mjs';

export function summarizeCaseCap({ config, policies }, discordanceProbability, caseCap) {
  const { horizon, alpha } = config;
  // Independent case indicators give a binomial discordance count at the cap.
  const mass = new Float64Array(caseCap + 1);
  mass[0] = (1 - discordanceProbability) ** caseCap;
  for (let n = 1; n <= caseCap; n++) {
    mass[n] = mass[n - 1] * (caseCap - n + 1) / n * discordanceProbability / (1 - discordanceProbability);
  }
  const reach = new Float64Array(caseCap + 2);
  for (let n = caseCap; n >= 0; n--) reach[n] = reach[n + 1] + mass[n];

  const results = Object.entries(policies).map(([policy, { rows, nullRisk, power }]) => {
    const rejectedDiscordances = rows.reduce((sum, row) => sum + row.n * row.altFirst, 0);
    // Discordance indicators are independent of the sequence of discordant signs.
    const powerByCaseCap = rows.reduce((sum, row) => sum + row.altFirst * (reach[row.n] ?? 0), 0);
    return {
      policy,
      nullRisk,
      fitsCeiling: nullRisk <= alpha,
      power,
      expectedDiscordances: rejectedDiscordances + horizon * (1 - power),
      powerByCaseCap,
    };
  });
  return { reachHorizon: reach[horizon] ?? 0, results };
}

function main() {
  const pilotDiscordance = 0.4;
  const pairedLift = 0.08;
  const totalCaseCap = 250;
  const horizon = 100;
  const alpha = 0.05;
  const q = (1 + pairedLift / pilotDiscordance) / 2;

  const design = audit({ horizon, stride: 1, alpha, alternative: q });
  const { reachHorizon, results } = summarizeCaseCap(design, pilotDiscordance, totalCaseCap);
  console.log(`Pilot discordance ${formatProbability(pilotDiscordance)}, paired lift ${formatProbability(pairedLift)}, q=${q.toFixed(2)}.`);
  console.log(`Horizon ${horizon}, case cap ${totalCaseCap}, null-risk ceiling ${formatProbability(alpha)}.`);
  console.log('Cases are independent, and their discordance indicators are independent of the sequence of discordant signs.');
  console.log(`Chance of reaching the horizon by the case cap: ${formatProbability(reachHorizon)}.`);
  console.table(results.map(row => ({
    Rule: POLICY_LABELS[row.policy],
    'Null risk': formatProbability(row.nullRisk),
    'Fits ceiling': row.fitsCeiling ? 'Yes' : 'No',
    'Power through horizon': formatProbability(row.power),
    'Expected discordances without case cap': row.expectedDiscordances.toFixed(2),
    'Power by case cap': formatProbability(row.powerByCaseCap),
  })));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();
