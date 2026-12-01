import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import { parseArgs } from 'node:util';
import {
  alternativeWeightNotice, audit, auditCsv, DEFAULT_CONFIG, demoPairs, formatProbability,
  noCrossingStatus, parseAlternativeDecimal, parsePairsCsv, parseWholeNumber, replay, scaleDecimal,
} from '../docs/engine.mjs';

const MAX_CSV_BYTES = 4 * 1024 * 1024;
const policyLabels = [
  ['fixed', 'Final only'],
  ['naive', 'Repeated'],
  ['spending', 'Alpha spending'],
  ['anytime', 'Anytime-valid'],
];
const help = `Usage: npm run --silent demo -- [options]

  --horizon <n>       Planned number of discordances (1-1000)
  --stride <n>        Interval between scheduled looks (1-1000)
  --alpha <decimal>   Exact decimal false-positive target (0 < alpha < 1)
  --alternative <q>   A-win probability among discordances (0 <= q <= 1)
  --pairs <file>      Replay a local a,b CSV (up to 100,000 pairs and 4 MiB)
  --csv               Write the design results as CSV
  --help              Show these options

Defaults: horizon 100, stride 1, alpha 0.05, alternative 0.60, synthetic pairs.
Replay indices are one-based data-pair numbers. Blank CSV lines are skipped.
`;

async function readPairs(filename) {
  const sizeError = 'The paired CSV exceeds the 4 MiB limit.';
  try {
    const file = await stat(filename);
    if (!file.isFile()) throw new TypeError('The paired CSV must be a regular file.');
    if (file.size > MAX_CSV_BYTES) throw new RangeError(sizeError);

    // The end offset is inclusive, allowing one sentinel byte if the file has grown.
    const chunks = [];
    for await (const chunk of createReadStream(filename, { end: MAX_CSV_BYTES })) chunks.push(chunk);
    const content = Buffer.concat(chunks);
    if (content.length > MAX_CSV_BYTES) throw new RangeError(sizeError);
    return parsePairsCsv(content.toString('utf8'));
  } catch (error) {
    if (error.code) throw new Error(`Cannot read the paired CSV (${error.code}).`);
    throw error;
  }
}

function decimalLabel(value) {
  const [whole, fraction = ''] = scaleDecimal(value).split('.');
  return `${whole}.${fraction.padEnd(2, '0')}`;
}

function percentLabel(value) {
  const [whole, fraction = ''] = scaleDecimal(value, 2).split('.');
  return `${whole}.${fraction.padEnd(2, '0')}%`;
}

function printAudit(result) {
  const { horizon, alpha, alternative } = result.config;
  const lookCount = result.looks.length;
  const lookLabel = lookCount === 1 ? 'look' : 'looks';
  console.log(`Target ${percentLabel(alpha)}; ${lookCount} ${lookLabel} through ${horizon} discordances.`);
  console.log(`               False positive   Power at q=${decimalLabel(alternative)}`);
  for (const [key, label] of policyLabels) {
    const { nullRisk, power } = result.policies[key];
    console.log(label.padEnd(15) + formatProbability(nullRisk).padStart(14) + formatProbability(power).padStart(17));
  }
}

function printReplay(observed, horizon, synthetic) {
  const { aWins, bWins, discordant, firstCrossings, monitored, monitoredAWins, monitoredBWins, pairCount, rows } = observed;
  const source = synthetic ? 'Synthetic' : 'Local';
  console.log(`${source} replay: ${pairCount} input pairs, ${discordant} discordant, ${monitored} monitored, ${rows.length} scheduled looks reached.`);
  console.log(`Full-file A/B wins: ${aWins} A, ${bWins} B. Monitored A/B wins: ${monitoredAWins} A, ${monitoredBWins} B.`);
  for (const [key, label] of policyLabels) {
    const crossing = firstCrossings[key];
    const status = crossing
      ? `First rejects at discordance ${crossing.n} (data pair ${crossing.pairIndex})`
      : noCrossingStatus(key, rows.length, monitored === horizon);
    console.log(`${label.padEnd(15)}${status}`);
  }
}

async function main() {
  const { values } = parseArgs({
    options: {
      horizon: { type: 'string' },
      stride: { type: 'string' },
      alpha: { type: 'string' },
      alternative: { type: 'string' },
      pairs: { type: 'string' },
      csv: { type: 'boolean' },
      help: { type: 'boolean' },
    },
  });

  if (values.help) {
    process.stdout.write(help);
    return;
  }

  const config = {
    horizon: parseWholeNumber(values.horizon ?? DEFAULT_CONFIG.horizon, 'Horizon'),
    stride: parseWholeNumber(values.stride ?? DEFAULT_CONFIG.stride, 'Look stride'),
    alpha: values.alpha ?? DEFAULT_CONFIG.alpha,
    alternative: parseAlternativeDecimal(values.alternative ?? DEFAULT_CONFIG.alternative),
  };
  const result = audit(config);
  const input = values.pairs === undefined ? null : await readPairs(values.pairs);
  const notice = alternativeWeightNotice(result.config.alternative);
  if (notice) console.error(`Crosslook: ${notice}`);
  if (values.csv) {
    process.stdout.write(auditCsv(result));
    return;
  }
  printAudit(result);
  printReplay(replay(input ?? demoPairs(), result), config.horizon, input === null);
}

try {
  await main();
} catch (error) {
  console.error(`Crosslook: ${error.message}\nUse --help for usage.`);
  process.exitCode = 1;
}
