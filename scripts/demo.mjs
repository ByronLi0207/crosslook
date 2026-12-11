#!/usr/bin/env node
import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import { parseArgs } from 'node:util';
import {
  alternativeWeightNotice, audit, auditCsv, decodeCsvBytes, DEFAULT_CONFIG, demoPairs, DuplicateCaseIdError, formatPairColumns,
  formatProbability, noCrossingStatus, parseAlternativeDecimal, parseWholeNumber, POLICY_LABELS,
  readPairsCsv, replay, replayCsv, scaleDecimal, spreadsheetCsv,
} from '../docs/engine.mjs';
import { runPlan } from './plan-example.mjs';
import { reportOptions, writeReplayReport } from './replay-report.mjs';
import { parseTrafficCsv } from './unpaired-csv.mjs';
import { simulateUnpaired } from './unpaired-simulation.mjs';

const MAX_CSV_BYTES = 4 * 1024 * 1024;
const policyColumnWidth = Math.max(...Object.values(POLICY_LABELS).map(label => label.length)) + 2;
const help = `Usage: crosslook [options]

  --horizon <n>       Planned number of pairs where A and B differ (1-1000)
  --stride <n>        Number of discordant pairs between looks (1-1000)
  --alpha <decimal>   False-positive target (0 < alpha < 1)
  --alternative <q>   A-win probability among discordances (0 <= q <= 1)
  --pairs <file>      Replay a local CSV with a,b and optional case_id (up to 100,000 pairs and 4 MiB)
  --delimiter <name>  Use comma (default), semicolon, or tab for a paired file. Requires --pairs.
  --a-column <name>   Use this exact header for outcome A. Requires --pairs.
  --b-column <name>   Use this exact header for outcome B. Requires --pairs.
  --id-column <name>  Use this exact header for case IDs. Requires --pairs.
  --reference-column <name>  Score A and B by exact match to this source column on each row.
                      Requires --pairs. Use without custom outcome labels.
  --success-value <text>  Use this custom success label in both outcome columns.
  --failure-value <text>  Use this custom failure label in both outcome columns.
                      Supply both custom labels with --pairs. They replace the default values.
  --allow-duplicate-case-ids  Treat rows with repeated case IDs as separate observations. Requires --pairs.
  --example           Replay the built-in example
  --csv               Write the design and per-look cutoffs as CSV
  --replay-csv        Write the replay as CSV. Requires --pairs or --example.
  --failures-csv      Write every pair with at least one failed outcome as CSV. Requires --pairs.
  --context-column <name>  Copy an exact source column into the failures CSV. Requires --failures-csv.
  --group-csv <name>   Write full-file counts and rates by an exact source header. Requires --pairs.
  --report <file>     Save a paired report to a new .md or .csv file.
                      Requires --pairs, --rule, --a-name, and --b-name.
  --rule <rule>       Report the prespecified rule: fixed, naive, spending, or anytime
  --a-name <name>     Name or version of system A for the report
  --b-name <name>     Name or version of system B for the report
  --score-definition <text>  Explain what a score of 1 means in the report
  --details           Show numerical details of any rounding warning
  --help              Show these options

Defaults: horizon 100, stride 1, alpha 0.05, alternative 0.60.
Use crosslook plan --help to plan around a total case budget.
Paired outcomes accept 0/1, true/false, yes/no, pass/fail, and passed/failed.
Extra columns are ignored unless selected.
Replay indices are one-based data-pair numbers. Blank CSV lines are skipped.
Use crosslook unpaired --help for independent A/B experiments.
`;

const unpairedHelp = `Usage: crosslook unpaired <traffic.csv> --baseline <rate> --variant <rate> [options]

The a_total,b_total columns contain cumulative observations at each planned look.
Both arms start with a positive count. Counts cannot decrease, and at least one
must increase each row. Use at most 100 looks and 1,000,000 observations per arm.
Extra columns are ignored. Quote counts containing thousands separators.

  --baseline <rate>   A conversion rate and common null rate (0 < rate < 1)
  --variant <rate>    Target B conversion rate (0 < rate < 1)
  --alpha <rate>      Two-sided target (default 0.05)
  --trials <n>        Simulations per scenario (1-100000, default 20000)
  --seed <n>          Seed (1-4294967295, default 42)
  --help              Show these options
`;

function parseCliArgs(config) {
  const parsed = parseArgs({ ...config, tokens: true });
  const seen = new Set();
  for (const token of parsed.tokens) {
    if (token.kind !== 'option' || token.value === undefined) continue;
    if (seen.has(token.name)) {
      throw new Error(`Option ${token.rawName} appears more than once. Remove the duplicate and provide one value.`);
    }
    seen.add(token.name);
  }
  return parsed;
}

async function readCsv(filename, kind) {
  const sizeError = kind === 'paired'
    ? `The paired CSV ${JSON.stringify(filename)} exceeds the 4 MiB limit. `
      + 'Export a smaller CSV with one row per matched case. You can omit unused columns to reduce its size.'
    : `The ${kind} CSV exceeds the 4 MiB limit.`;
  try {
    const file = await stat(filename);
    if (!file.isFile()) throw new TypeError(`The ${kind} CSV must be a regular file.`);
    if (file.size > MAX_CSV_BYTES) throw new RangeError(sizeError);

    // The end offset is inclusive, allowing one sentinel byte if the file has grown.
    const chunks = [];
    for await (const chunk of createReadStream(filename, { end: MAX_CSV_BYTES })) chunks.push(chunk);
    const content = Buffer.concat(chunks);
    if (content.length > MAX_CSV_BYTES) throw new RangeError(sizeError);
    return decodeCsvBytes(content, { ignoreBOM: true });
  } catch (error) {
    if (error instanceof SyntaxError) {
      throw new Error(`${JSON.stringify(filename)}: ${error.message}`, { cause: error });
    }
    if (error.code === 'ENOENT' || error.code === 'ENOTDIR') {
      throw new Error(`Cannot find the ${kind} CSV ${JSON.stringify(filename)}. Check the file name or use its full path.`);
    }
    if (error.code) throw new Error(`Cannot read the ${kind} CSV (${error.code}).`);
    throw error;
  }
}

async function readPairInput(values) {
  const filename = values.pairs;
  const csv = await readCsv(filename, 'paired');
  try {
    return readPairsCsv(csv, {
      allowDuplicateCaseIds: values['allow-duplicate-case-ids'],
      columns: { a: values['a-column'], b: values['b-column'], case_id: values['id-column'] },
      referenceColumn: values['reference-column'],
      groupBy: values['group-csv'],
      contextColumn: values['context-column'],
      delimiter: values.delimiter,
      outcomeValues: { success: values['success-value'], failure: values['failure-value'] },
    });
  } catch (error) {
    const override = error instanceof DuplicateCaseIdError
      ? ' If you intend to count each row separately, use --allow-duplicate-case-ids.' : '';
    throw new Error(`${JSON.stringify(filename)}: ${error.message}${override}`, { cause: error });
  }
}

function failuresCsv(pairs, context) {
  const header = ['data_pair_index', 'a', 'b'];
  if (pairs[0].length > 2) header.push('case_id');
  if (context) header.push('context');
  const rows = [header];
  for (const [index, pair] of pairs.entries()) {
    const [a, b] = pair;
    if (a !== 0 && b !== 0) continue;
    const row = [index + 1, ...pair];
    if (context) row.push(context[index]);
    rows.push(row);
  }
  return spreadsheetCsv(rows);
}

function groupCsv(pairs, groups) {
  const byGroup = new Map();
  for (const [index, [a, b]] of pairs.entries()) {
    const group = groups[index];
    const counts = byGroup.get(group) ?? { pairs: 0, a: 0, b: 0, discordant: 0 };
    counts.pairs++;
    counts.a += a;
    counts.b += b;
    counts.discordant += Number(a !== b);
    byGroup.set(group, counts);
  }
  const rows = [['group', 'pairs', 'a_successes', 'b_successes', 'a_success_pct', 'b_success_pct', 'discordant']];
  for (const [group, counts] of byGroup) {
    const percent = successes => (Math.round(10_000 * successes / counts.pairs) / 100).toFixed(2);
    rows.push([group, counts.pairs, counts.a, counts.b,
      percent(counts.a), percent(counts.b), counts.discordant]);
  }
  return spreadsheetCsv(rows);
}

function decimalLabel(value) {
  const [whole, fraction = ''] = scaleDecimal(value).split('.');
  return `${whole}.${fraction.padEnd(2, '0')}`;
}

function percentLabel(value) {
  const [whole, fraction = ''] = scaleDecimal(value, 2).split('.');
  return `${whole}.${fraction.padEnd(2, '0')}%`;
}

function probabilityOption(value, flag) {
  if (value === undefined) throw new Error(`${flag} is required.`);
  let exact;
  try {
    exact = scaleDecimal(value);
  } catch (error) {
    throw new RangeError(`${flag} is invalid. ${error.message}`);
  }
  const probability = Number(exact);
  if (!exact.startsWith('0.') || probability === 0 || probability === 1) {
    throw new RangeError(`${flag} must be strictly between 0 and 1 at numeric precision.`);
  }
  return probability;
}

function integerOption(value, flag, maximum) {
  const integer = Number(value);
  if (!/^\d+$/.test(value) || integer < 1 || integer > maximum) {
    throw new RangeError(`${flag} must be a whole number from 1 to ${maximum}.`);
  }
  return integer;
}

function estimateLabel(rate, trials) {
  const z = 1.959963984540054;
  const adjustment = z * z / trials;
  const center = (rate + adjustment / 2) / (1 + adjustment);
  const margin = z * Math.sqrt((rate * (1 - rate) + adjustment / 4) / trials) / (1 + adjustment);
  const lower = formatProbability(rate === 0 ? 0 : Math.max(0, center - margin));
  const upper = formatProbability(rate === 1 ? 1 : Math.min(1, center + margin));
  return `${formatProbability(rate)} [${lower}, ${upper}]`;
}

async function runUnpaired(args) {
  const { values, positionals } = parseCliArgs({
    args,
    allowPositionals: true,
    options: {
      baseline: { type: 'string' },
      variant: { type: 'string' },
      alpha: { type: 'string', default: '0.05' },
      trials: { type: 'string', default: '20000' },
      seed: { type: 'string', default: '42' },
      help: { type: 'boolean' },
    },
  });
  if (values.help) {
    process.stdout.write(unpairedHelp);
    return;
  }
  if (positionals.length !== 1) throw new Error('Provide one traffic CSV file.');
  const baseline = probabilityOption(values.baseline, '--baseline');
  const variant = probabilityOption(values.variant, '--variant');
  if (baseline === variant) throw new RangeError('--variant must differ from --baseline.');
  const alpha = probabilityOption(values.alpha, '--alpha');
  const trials = integerOption(values.trials, '--trials', 100_000);
  const seed = integerOption(values.seed, '--seed', 2 ** 32 - 1);
  const schedule = parseTrafficCsv(await readCsv(positionals[0], 'traffic'));
  const result = simulateUnpaired(schedule, { baseline, variant, alpha, trials, seed });
  const { aTotal, bTotal } = schedule.at(-1);
  const count = number => number.toLocaleString('en-US');
  const lookLabel = schedule.length === 1 ? 'look' : 'looks';
  const labels = { ...POLICY_LABELS, spending: 'Bonferroni split over looks' };
  const labelWidth = Math.max(...Object.values(labels).map(label => label.length)) + 2;
  console.log(`Simulated unpaired A/B: ${count(trials)} trials per scenario, seed ${seed}.`);
  console.log(`${schedule.length} ${lookLabel} through ${count(aTotal)} A and ${count(bTotal)} B observations.`);
  console.log(`Target ${percentLabel(alpha)}. Null A=B=${percentLabel(baseline)}; alternative A=${percentLabel(baseline)}, B=${percentLabel(variant)}.`);
  console.log(`${'Rule'.padEnd(labelWidth)}${'False positive'.padEnd(27)}Power (95% Monte Carlo intervals for both)`);
  for (const [key, label] of Object.entries(labels)) {
    const { falsePositive, power } = result[key];
    console.log(label.padEnd(labelWidth) + estimateLabel(falsePositive, trials).padEnd(27) + estimateLabel(power, trials));
  }
  const sparse = (size, rate) => size * Math.min(rate, 1 - rate) < 5;
  if (schedule.some(look => sparse(look.aTotal, baseline) || sparse(look.bTotal, baseline) || sparse(look.bTotal, variant))) {
    console.log('Some looks have fewer than 5 expected events or non-events in an arm. The pooled z approximation can be inaccurate.');
  }
}

function printDesign(result) {
  const { horizon, alpha, alternative } = result.config;
  const { naive, fixed } = result.policies;
  const peekingRisk = formatProbability(naive.nullRisk, naive.nullEndpoint);
  const finalRisk = formatProbability(fixed.nullRisk, fixed.nullEndpoint);
  console.log(`Repeated peeking has a ${peekingRisk} false-positive risk. Testing once at the end has a ${finalRisk} risk.`);
  const lookCount = result.looks.length;
  const lookLabel = lookCount === 1 ? 'look' : 'looks';
  console.log(`Target ${percentLabel(alpha)} across ${lookCount} scheduled ${lookLabel} through ${horizon} discordant pairs.`);
  console.log(`${' '.repeat(policyColumnWidth)}False positive   Power at q=${decimalLabel(alternative)}`);
  for (const [key, label] of Object.entries(POLICY_LABELS)) {
    const { nullRisk, nullEndpoint, power, powerEndpoints } = result.policies[key];
    const riskLabel = formatProbability(nullRisk, nullEndpoint);
    const powerLabel = formatProbability(power, powerEndpoints.total);
    console.log(label.padEnd(policyColumnWidth) + riskLabel.padStart(14) + powerLabel.padStart(17));
  }
  console.log('q is the A-win probability among discordances. Power counts rejection in either direction.');
  console.log('Use --csv > design.csv to save the cutoffs for each look.');
}

function printReplay(observed, horizon, columns) {
  const {
    aWins, bWins, discordant, firstCrossings, jointSuccesses,
    monitored, monitoredAWins, monitoredBWins, pairCount, rows,
  } = observed;
  const source = columns ? 'Local' : 'Synthetic';
  const lookLabel = rows.length === 1 ? 'scheduled look' : 'scheduled looks';
  console.log(`${source} replay: ${pairCount} pairs, ${discordant} discordant, ${monitored} within the plan, ${rows.length} ${lookLabel} reached.`);
  if (columns) console.log(`Input columns: ${formatPairColumns(columns)}.`);
  console.log(`Discordant wins in the file: ${aWins} A, ${bWins} B. Discordant wins within the plan: ${monitoredAWins} A, ${monitoredBWins} B.`);
  if (columns) {
    const aRate = formatProbability((jointSuccesses + aWins) / pairCount);
    const bRate = formatProbability((jointSuccesses + bWins) / pairCount);
    const difference = (100 * (aWins - bWins) / pairCount).toFixed(2);
    console.log(`Success rates in the file: A ${aRate}, B ${bRate}. A minus B: ${difference} percentage points.`);
  }
  for (const [key, label] of Object.entries(POLICY_LABELS)) {
    const crossing = firstCrossings[key];
    let status = noCrossingStatus(key, rows.length, monitored === horizon);
    if (crossing) {
      const otherWins = crossing.n - crossing.aWins;
      const direction = crossing.aWins > otherWins ? 'A' : 'B';
      const caseLabel = crossing.caseId === undefined ? '' : `, case_id ${JSON.stringify(crossing.caseId)}`;
      status = `First rejects in favor of ${direction} at discordance ${crossing.n} (data pair ${crossing.pairIndex}${caseLabel}, ${crossing.aWins} A wins and ${otherWins} B wins)`;
    }
    console.log(`${label.padEnd(policyColumnWidth)}${status}`);
  }
  if (columns) console.log('Choosing or changing the plan after seeing outcomes makes the replay exploratory.');
  console.log('Use --replay-csv > replay.csv to save the observed looks and cutoffs.');
}

async function main() {
  if (process.argv[2] === 'plan') {
    runPlan(process.argv.slice(3));
    return;
  }
  if (process.argv[2] === 'unpaired') {
    await runUnpaired(process.argv.slice(3));
    return;
  }
  const { values } = parseCliArgs({
    options: {
      horizon: { type: 'string' },
      stride: { type: 'string' },
      alpha: { type: 'string' },
      alternative: { type: 'string' },
      pairs: { type: 'string' },
      delimiter: { type: 'string' },
      'a-column': { type: 'string' },
      'b-column': { type: 'string' },
      'id-column': { type: 'string' },
      'reference-column': { type: 'string' },
      'success-value': { type: 'string' },
      'failure-value': { type: 'string' },
      'allow-duplicate-case-ids': { type: 'boolean' },
      example: { type: 'boolean' },
      csv: { type: 'boolean' },
      'replay-csv': { type: 'boolean' },
      'failures-csv': { type: 'boolean' },
      'context-column': { type: 'string' },
      'group-csv': { type: 'string' },
      report: { type: 'string' },
      rule: { type: 'string' },
      'a-name': { type: 'string' },
      'b-name': { type: 'string' },
      'score-definition': { type: 'string' },
      details: { type: 'boolean' },
      help: { type: 'boolean' },
    },
  });

  if (values.help) {
    process.stdout.write(help);
    return;
  }
  if (values.csv && values['replay-csv']) {
    throw new Error('Choose either --csv or --replay-csv.');
  }
  if (values.example && values.pairs !== undefined) {
    throw new Error('Choose either --pairs FILE or --example.');
  }
  if (values['replay-csv'] && !values.example && values.pairs === undefined) {
    throw new Error('--replay-csv requires --pairs FILE or --example.');
  }
  if (values['failures-csv']) {
    if (values.csv || values['replay-csv'] || values.report !== undefined) {
      throw new Error('Choose one of --csv, --replay-csv, --report, or --failures-csv.');
    }
    if (values.pairs === undefined) throw new Error('--failures-csv requires --pairs FILE.');
  }
  const contextColumn = values['context-column'];
  if (contextColumn !== undefined && !values['failures-csv']) {
    throw new Error('--context-column requires --failures-csv.');
  }
  const groupBy = values['group-csv'];
  if (groupBy !== undefined) {
    if (values.csv || values['replay-csv'] || values['failures-csv'] || values.report !== undefined) {
      throw new Error('Use --group-csv on its own, without another export option.');
    }
    if (values.pairs === undefined) throw new Error('--group-csv requires --pairs FILE.');
  }
  if (values['allow-duplicate-case-ids'] && values.pairs === undefined) {
    throw new Error('--allow-duplicate-case-ids requires --pairs FILE.');
  }
  const mappingFlag = ['a-column', 'b-column', 'id-column', 'reference-column', 'delimiter', 'success-value', 'failure-value']
    .find(flag => values[flag] !== undefined);
  if (mappingFlag && values.pairs === undefined) throw new Error(`--${mappingFlag} requires --pairs FILE.`);
  const report = reportOptions(values);
  if (values['failures-csv'] || groupBy !== undefined) {
    const { pairs, columns, groups, context } = await readPairInput(values);
    const groupLabel = groups ? `, group = ${JSON.stringify(groupBy)}` : '';
    const contextLabel = context ? `, context = ${JSON.stringify(contextColumn)}` : '';
    console.error(`Input columns: ${formatPairColumns(columns)}${groupLabel}${contextLabel}.`);
    process.stdout.write(groups ? groupCsv(pairs, groups) : failuresCsv(pairs, context));
    return;
  }

  const config = {
    horizon: parseWholeNumber(values.horizon ?? DEFAULT_CONFIG.horizon, 'Horizon'),
    stride: parseWholeNumber(values.stride ?? DEFAULT_CONFIG.stride, 'Look stride'),
    alpha: values.alpha ?? DEFAULT_CONFIG.alpha,
    alternative: parseAlternativeDecimal(values.alternative ?? DEFAULT_CONFIG.alternative),
  };
  const result = audit(config);
  const input = values.pairs === undefined ? null : await readPairInput(values);
  const notice = alternativeWeightNotice(result.config.alternative);
  if (notice) {
    const message = values.details ? notice : 'The alternative is so close to 0 or 1 that a win probability rounds to an endpoint. Use --details for how this affects the calculation.';
    console.error(`Crosslook: ${message}`);
  }
  if (input && (values.csv || values['replay-csv'] || report?.format === '.csv')) {
    console.error(`Input columns: ${formatPairColumns(input.columns)}.`);
  }
  if (values.csv) {
    process.stdout.write(auditCsv(result));
    return;
  }
  const observed = input || values.example ? replay(input?.pairs ?? demoPairs(), result) : null;
  if (report) {
    await writeReplayReport(report, result, observed, input);
    return;
  }
  if (values['replay-csv']) {
    process.stdout.write(replayCsv(result, observed));
    return;
  }
  printDesign(result);
  if (observed) {
    console.log();
    printReplay(observed, config.horizon, input?.columns);
  }
}

try {
  await main();
} catch (error) {
  const command = process.argv[2];
  const helpCommand = command === 'plan' || command === 'unpaired' ? `crosslook ${command} --help` : '--help';
  console.error(`Crosslook: ${error.message}\nUse ${helpCommand} for usage.`);
  process.exitCode = 1;
}
