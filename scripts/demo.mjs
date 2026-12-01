import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import { parseArgs } from 'node:util';
import { audit, auditCsv, DEFAULT_CONFIG, demoPairs, parsePairsCsv, replay } from '../docs/engine.mjs';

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
  --alpha <number>    Nominal false-positive target as a fraction (0 < alpha < 1)
  --alternative <q>   A-win probability among discordances (0 <= q <= 1)
  --pairs <file>      Replay a local a,b CSV (up to 100,000 pairs and 4 MiB)
  --csv               Write the design results as CSV
  --help              Show these options

Defaults: horizon 100, stride 1, alpha 0.05, alternative 0.60, synthetic pairs.
`;

function decimal(flag, value) {
  if (!/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i.test(value)) {
    throw new TypeError(`--${flag} must be a finite decimal number.`);
  }
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) throw new RangeError(`--${flag} must be a finite decimal number.`);
  return parsed;
}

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
  const rounded = value.toFixed(2);
  return Number(rounded) === value ? rounded : String(value);
}

function percentLabel(value) {
  const [coefficient, exponent = '0'] = String(value).split('e');
  const percentage = Number(`${coefficient}e${Number(exponent) + 2}`);
  return `${decimalLabel(percentage)}%`;
}

function printAudit(result) {
  const pct = value => `${(value * 100).toFixed(2)}%`;
  const { horizon, alpha, alternative } = result.config;
  const lookCount = result.looks.length;
  const lookLabel = lookCount === 1 ? 'look' : 'looks';
  console.log(`Target ${percentLabel(alpha)}; ${lookCount} ${lookLabel} through ${horizon} discordances.`);
  console.log(`               False positive   Power at q=${decimalLabel(alternative)}`);
  for (const [key, label] of policyLabels) {
    const { nullRisk, power } = result.policies[key];
    console.log(label.padEnd(15) + pct(nullRisk).padStart(14) + pct(power).padStart(17));
  }
}

function printReplay(observed, horizon, synthetic) {
  const { discordant, firstCrossings, monitored, pairCount, rows } = observed;
  const { naive } = firstCrossings;
  if (synthetic && naive) {
    console.log(`Synthetic replay: repeated p-value first rejects at discordance ${naive.n} (pair ${naive.pairIndex}).`);
    return;
  }
  const source = synthetic ? 'Synthetic' : 'Local';
  console.log(`${source} replay: ${pairCount} input pairs, ${discordant} discordant, ${monitored} monitored, ${rows.length} scheduled looks reached.`);
  for (const [key, label] of policyLabels) {
    const crossing = firstCrossings[key];
    let status = 'No rejection at observed looks';
    if (crossing) status = `First rejects at discordance ${crossing.n} (pair ${crossing.pairIndex})`;
    else if (key === 'fixed' && monitored < horizon) status = 'Final look not reached';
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

  const config = { ...DEFAULT_CONFIG };
  for (const key of Object.keys(config)) {
    if (values[key] !== undefined) config[key] = decimal(key, values[key]);
  }
  const result = audit(config);
  const input = values.pairs === undefined ? null : await readPairs(values.pairs);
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
