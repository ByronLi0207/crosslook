import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import {
  audit, auditCsv, DEFAULT_CONFIG, formatProbability, MAX_HORIZON, MAX_PAIRS,
  parseWholeNumber, POLICY_LABELS, scaleDecimal,
} from '../docs/engine.mjs';

const help = `Usage: crosslook plan [options]

  --pilot-discordance <p>  Discordant fraction among paired cases (0 to 1)
  --paired-lift <delta>    A minus B accuracy as a signed fraction (-p to p)
  --case-cap <n>          Total paired cases (0 to ${MAX_PAIRS})
  --horizon <n>           Planned discordances (1 to ${MAX_HORIZON})
  --stride <n>            Interval between scheduled looks (1 to ${MAX_HORIZON})
  --alpha <decimal>       False-positive target (0 < alpha < 1)
  --csv                   Write the design and per-look cutoffs as CSV
  --details               Show uncapped expected discordances and model assumptions
  --help                  Show these options

Defaults: pilot discordance 0.4, paired lift 0.08, case cap 250,
horizon ${DEFAULT_CONFIG.horizon}, stride ${DEFAULT_CONFIG.stride}, alpha ${DEFAULT_CONFIG.alpha}.
Use --paired-lift=-0.08 for a negative lift.
`;

function discordantWinProbability(pilotText, liftText) {
  // With no discordances the sign probability is immaterial to capped power.
  if (pilotText === '0') return 0.5;

  const [pilotWhole, pilotFraction = ''] = pilotText.split('.');
  const [liftWhole, liftFraction = ''] = liftText.split('.');
  const places = Math.max(pilotFraction.length, liftFraction.length);
  const pilot = BigInt(pilotWhole + pilotFraction.padEnd(places, '0'));
  const lift = BigInt(liftWhole + liftFraction.padEnd(places, '0'));
  const numerator = pilot + lift;
  const denominator = 2n * pilot;
  if (numerator === 0n) return 0;

  // Round the exact ratio to 53 binary digits, using ties to even.
  const lengthDifference = denominator.toString(2).length - numerator.toString(2).length;
  let shift = 52 + lengthDifference;
  if ((numerator << BigInt(lengthDifference)) < denominator) shift++;
  const scaled = numerator << BigInt(shift);
  const quotient = scaled / denominator;
  const remainder = scaled % denominator;
  const roundUp = 2n * remainder > denominator
    || (2n * remainder === denominator && quotient % 2n !== 0n);
  return Number(roundUp ? quotient + 1n : quotient) * 2 ** -shift;
}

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

export function runPlan(args) {
  const { values, tokens } = parseArgs({
    args,
    tokens: true,
    options: {
      'pilot-discordance': { type: 'string' },
      'paired-lift': { type: 'string' },
      'case-cap': { type: 'string' },
      horizon: { type: 'string' },
      stride: { type: 'string' },
      alpha: { type: 'string' },
      csv: { type: 'boolean' },
      details: { type: 'boolean' },
      help: { type: 'boolean' },
    },
  });
  const seen = new Set();
  for (const token of tokens) {
    if (token.kind !== 'option' || token.value === undefined) continue;
    if (seen.has(token.name)) {
      throw new Error(`Option --${token.name} appears more than once. Remove the duplicate and provide one value.`);
    }
    seen.add(token.name);
  }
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
  if ((pilotDiscordance === 0 || pilotDiscordance === 1) && pilotText !== String(pilotDiscordance)) {
    throw new RangeError('--pilot-discordance rounds to zero or one at case-budget precision. Enter an exact endpoint or a value farther from it.');
  }
  const q = discordantWinProbability(pilotText, liftText);
  if ((q === 0 && liftText !== `-${pilotText}`) || (q === 1 && liftText !== pilotText)) {
    throw new RangeError('--paired-lift makes the A-win probability round to zero or one at sign-probability precision. Use a lift farther from the pilot bounds, or enter the exact bound for a certain outcome.');
  }

  const design = audit({ horizon, stride, alpha, alternative: q });
  if (values.csv) {
    process.stdout.write(auditCsv(design));
    return;
  }

  const { reachHorizon, results } = summarizeCaseCap(design, pilotDiscordance, totalCaseCap);
  const [ceilingWhole, ceilingFraction = ''] = scaleDecimal(design.config.alpha, 2).split('.');
  const ceilingLabel = `${ceilingWhole}.${ceilingFraction.padEnd(2, '0')}%`;
  const [liftWhole, liftFraction = ''] = scaleDecimal(liftText, 2).split('.');
  const liftLabel = `${liftWhole}.${liftFraction.padEnd(2, '0')}`;
  console.log(`Chance of reaching ${horizon} discordant pairs within ${totalCaseCap} cases: ${formatProbability(reachHorizon)}.`);
  console.log(`Pilot disagreement ${formatProbability(pilotDiscordance)}. Accuracy change for A minus B: ${liftLabel} percentage points.`);
  console.log(`The false-positive target is ${ceilingLabel} across ${design.looks.length} scheduled looks through the horizon.`);
  console.log('Rule              False positive   Fits target   Power at horizon   Power by case cap');
  for (const row of results) {
    const policy = design.policies[row.policy];
    const risk = formatProbability(row.nullRisk, policy.nullEndpoint);
    const power = formatProbability(row.power, policy.powerEndpoints.total);
    const fits = row.fitsCeiling ? 'Yes' : 'No';
    console.log(POLICY_LABELS[row.policy].padEnd(18) + risk.padStart(14) + fits.padStart(14) + power.padStart(19) + formatProbability(row.powerByCaseCap).padStart(20));
  }
  if (pilotDiscordance === 0) console.log('With no discordances, power at the horizon uses equal A and B win probabilities as a reference.');
  console.log('Use --csv > design.csv to save the cutoffs for each look.');
  if (values.details) {
    console.log('Cases are independent, and their discordance indicators are independent of the sequence of discordant signs.');
    console.log('Expected discordances without the case cap:');
    for (const row of results) {
      console.log(`${POLICY_LABELS[row.policy]}: ${row.expectedDiscordances.toFixed(2)}`);
    }
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    runPlan(process.argv.slice(2));
  } catch (error) {
    console.error(`Crosslook: ${error.message}\nUse --help for usage.`);
    process.exitCode = 1;
  }
}
