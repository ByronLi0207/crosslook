import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import {
  audit, DEFAULT_CONFIG, formatProbability, MAX_HORIZON, MAX_PAIRS,
  parseWholeNumber, POLICY_LABELS, scaleDecimal,
} from '../docs/engine.mjs';

const help = `Usage: node scripts/plan-example.mjs [options]

  --pilot-discordance <p>  Discordant fraction among paired cases (0 to 1)
  --paired-lift <delta>    A minus B accuracy as a signed fraction (-p to p)
  --case-cap <n>          Total paired cases (0 to ${MAX_PAIRS})
  --horizon <n>           Planned discordances (1 to ${MAX_HORIZON})
  --stride <n>            Interval between scheduled looks (1 to ${MAX_HORIZON})
  --alpha <decimal>       Exact decimal null-risk ceiling (0 < alpha < 1)
  --help                  Show these options

Defaults: pilot discordance 0.4, paired lift 0.08, case cap 250,
horizon ${DEFAULT_CONFIG.horizon}, stride ${DEFAULT_CONFIG.stride}, alpha ${DEFAULT_CONFIG.alpha}.
Use --paired-lift=-0.08 for a negative lift.
`;

function binomialReach(caseCap, probability) {
  const reach = new Float64Array(caseCap + 1);
  if (probability === 0) {
    reach[0] = 1;
    return reach;
  }
  if (probability === 1) return reach.fill(1);

  // Seed the largest mass with a relative weight of one to avoid underflow.
  const complement = 1 - probability;
  const mode = Math.min(caseCap, Math.floor((caseCap + 1) * probability));
  reach[mode] = 1;
  for (let n = mode; n > 0; n--) {
    reach[n - 1] = reach[n] * (n * complement / ((caseCap - n + 1) * probability));
  }
  for (let n = mode; n < caseCap; n++) {
    reach[n + 1] = reach[n] * ((caseCap - n) * probability / ((n + 1) * complement));
  }

  // Accumulate upper tails directly and normalize by the total relative mass.
  for (let n = caseCap - 1; n >= 0; n--) reach[n] += reach[n + 1];
  const total = reach[0];
  for (let n = 0; n <= caseCap; n++) reach[n] /= total;
  return reach;
}

export function summarizeCaseCap({ config, policies }, discordanceProbability, caseCap) {
  // Independent case indicators give a binomial discordance count at the cap.
  const reach = binomialReach(caseCap, discordanceProbability);
  const { horizon } = config;

  const results = Object.entries(policies).map(([policy, { rows, nullRisk, fitsCeiling, power }]) => {
    const rejectedDiscordances = rows.reduce((sum, row) => sum + row.n * row.altFirst, 0);
    // Discordance indicators are independent of the sequence of discordant signs.
    const powerByCaseCap = rows.reduce((sum, row) => sum + row.altFirst * (reach[row.n] ?? 0), 0);
    return {
      policy,
      nullRisk,
      fitsCeiling,
      power,
      expectedDiscordances: rejectedDiscordances + horizon * (1 - power),
      powerByCaseCap: Math.min(power, powerByCaseCap),
    };
  });
  return { reachHorizon: reach[horizon] ?? 0, results };
}

function main() {
  const { values } = parseArgs({
    options: {
      'pilot-discordance': { type: 'string' },
      'paired-lift': { type: 'string' },
      'case-cap': { type: 'string' },
      horizon: { type: 'string' },
      stride: { type: 'string' },
      alpha: { type: 'string' },
      help: { type: 'boolean' },
    },
  });
  if (values.help) {
    process.stdout.write(help);
    return;
  }

  const pilotText = scaleDecimal(values['pilot-discordance'] ?? 0.4);
  if (pilotText < '0' || pilotText > '1') {
    throw new RangeError('Pilot discordance must be between 0 and 1.');
  }
  const liftText = scaleDecimal(values['paired-lift'] ?? 0.08);
  // Canonical decimal strings in [0, 1] sort in numerical order.
  if (liftText.replace(/^-/, '') > pilotText) {
    throw new RangeError('Paired lift must be between minus and plus the pilot discordance.');
  }
  const caseCapText = scaleDecimal(values['case-cap'] ?? 250);
  const totalCaseCap = Number(caseCapText);
  if (!/^\d+$/.test(caseCapText) || totalCaseCap > MAX_PAIRS) {
    throw new RangeError(`Case cap must be a whole number from 0 to ${MAX_PAIRS}.`);
  }
  const horizon = parseWholeNumber(values.horizon ?? DEFAULT_CONFIG.horizon, 'Horizon');
  const stride = parseWholeNumber(values.stride ?? DEFAULT_CONFIG.stride, 'Look stride');
  const alpha = values.alpha ?? DEFAULT_CONFIG.alpha;
  const pilotDiscordance = Number(pilotText);
  const pairedLift = Number(liftText);
  // With no discordances the sign probability is immaterial to capped power.
  const q = pilotDiscordance === 0 ? 0.5 : (1 + pairedLift / pilotDiscordance) / 2;

  const design = audit({ horizon, stride, alpha, alternative: q });
  const { reachHorizon, results } = summarizeCaseCap(design, pilotDiscordance, totalCaseCap);
  const qLabel = q.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 16 });
  const [ceilingWhole, ceilingFraction = ''] = scaleDecimal(design.config.alpha, 2).split('.');
  const ceilingLabel = `${ceilingWhole}.${ceilingFraction.padEnd(2, '0')}%`;
  console.log(`Pilot discordance ${formatProbability(pilotDiscordance)}, paired lift ${formatProbability(pairedLift)}, q=${qLabel}.`);
  if (pilotDiscordance === 0) console.log('At zero pilot discordance, q is a reference value for the horizon-only calculation.');
  console.log(`Horizon ${horizon}, look stride ${stride}, case cap ${totalCaseCap}, null-risk ceiling ${ceilingLabel}.`);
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

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    main();
  } catch (error) {
    console.error(`Crosslook: ${error.message}\nUse --help for usage.`);
    process.exitCode = 1;
  }
}
