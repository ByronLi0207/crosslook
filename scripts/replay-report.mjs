import { readFile, writeFile } from 'node:fs/promises';
import { basename, extname } from 'node:path';
import { formatPairColumns, noCrossingStatus, POLICY_LABELS, scaleDecimal, spreadsheetCsv } from '../docs/engine.mjs';

export function reportOptions(values) {
  const { report: output, rule, pairs, 'a-name': aName, 'b-name': bName,
    'score-definition': score, 'allow-duplicate-case-ids': allowDuplicates } = values;
  if (output === undefined) {
    if ([rule, aName, bName, score].some(value => value !== undefined)) {
      throw new Error('A rule, version name, or score definition requires --report FILE.');
    }
    return null;
  }
  if (values.csv || values['replay-csv']) throw new Error('Choose one of --csv, --replay-csv, or --report.');
  if (pairs === undefined) throw new Error('--report requires --pairs FILE.');
  const format = extname(output).toLowerCase();
  if (!['.md', '.csv'].includes(format)) throw new Error('--report needs a .md or .csv file name.');
  if (!Object.hasOwn(POLICY_LABELS, rule)) {
    throw new Error(`--rule must be one of ${Object.keys(POLICY_LABELS).join(', ')}.`);
  }
  if (aName === undefined || bName === undefined) {
    throw new Error('--report requires both --a-name and --b-name. Give each system a name or version.');
  }
  const reference = values['reference-column'];
  const scoreDefinition = score ?? (reference === undefined ? 'Success as coded in the input'
    : `Exact match to the value in ${JSON.stringify(reference)} on the same row`);
  for (const [flag, value] of [['--a-name', aName], ['--b-name', bName], ['--score-definition', scoreDefinition]]) {
    if (!value?.trim() || /[\r\n]/.test(value)) throw new Error(`${flag} requires nonblank text on one line.`);
  }
  return { output, format, source: basename(pairs), rule, aName: aName.trim(), bName: bName.trim(),
    score: scoreDefinition.trim(), allowDuplicates: Boolean(allowDuplicates) };
}

const csvHeadings = ['Summary', 'Parts or cases', 'Case ID at crossing', 'Disagreements', 'A successes',
  'A success rate (%)', 'B successes', 'B success rate (%)', 'A minus B (percentage points)'];

function snapshot(label, count, caseId, disagreements, a, b) {
  const percent = total => (100 * total / count).toFixed(2);
  return { label, count, caseId, disagreements, a, aRate: percent(a), b, bRate: percent(b), difference: percent(a - b) };
}

function csvSnapshot({ label, count, caseId, disagreements, a, aRate, b, bRate, difference }) {
  return [label, count, caseId, disagreements, a, aRate, b, bRate, difference];
}

function formatCsv(columns, rows) {
  const populated = columns.map((_, i) => rows.some(row => row[i] !== ''));
  return spreadsheetCsv([columns, ...rows].map(row => row.filter((_, i) => populated[i])));
}

function markdownTable(columns, rows) {
  const field = value => String(value).replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
    .replace(/[\\|`*_~\[\]]/g, '\\$&').replace(/\r?\n/g, ' ');
  return [columns, columns.map(() => '---'), ...rows].map(row => `| ${row.map(field).join(' | ')} |`).join('\n');
}

export async function writeReplayReport(options, design, observed, { pairs, columns }) {
  const { output, format, source, rule, aName, bName, score, allowDuplicates } = options;
  const { config: { alpha, stride, horizon }, looks } = design;
  const { pairCount, discordant, jointSuccesses, aWins, bWins, monitored } = observed;
  const crossing = observed.firstCrossings[rule];
  const direction = crossing && (crossing.aWins > crossing.n - crossing.aWins ? 'A' : 'B');
  const conclusion = crossing ? `First crossing favors ${direction} at data pair ${crossing.pairIndex}.`
    : `${noCrossingStatus(rule, observed.rows.length, monitored === horizon)}.`;
  const { version } = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'));
  const ruleName = POLICY_LABELS[rule];
  const runDetails = [['Crosslook version', version], ['Input file', source], ['Rule', ruleName]];
  const versions = [['A version', aName], ['B version', bName]];
  const scoring = [['Score of 1', score], ['False-positive target (%)', scaleDecimal(alpha, 2)]];
  const full = snapshot('Full file', pairCount, '', discordant, jointSuccesses + aWins, jointSuccesses + bWins);
  const lookIndex = crossing ? looks.indexOf(crossing.n) : -1;
  const boundary = design.policies[rule].rows[lookIndex];
  let first;
  if (crossing) {
    let a = 0;
    let b = 0;
    for (let i = 0; i < crossing.pairIndex; i++) {
      a += pairs[i][0];
      b += pairs[i][1];
    }
    first = snapshot('First crossing', crossing.pairIndex, crossing.caseId ?? '', crossing.n, a, b);
  }
  let content;
  if (format === '.csv') {
    const metadata = [...versions, ['Conclusion', conclusion], ...runDetails, ...scoring,
      ['Check every (disagreements)', stride], ['Final check (disagreements)', horizon],
      ['Scheduled checks reached', observed.rows.length], ['Scheduled checks planned', looks.length]];
    if (allowDuplicates) metadata.push(['Repeated case IDs allowed', true]);
    const crossingHeadings = ['A wins at crossing', 'Lower crossing cutoff (A wins)', 'Upper crossing cutoff (A wins)'];
    const rows = [[...csvSnapshot(full), ...metadata.map(([, value]) => value), ...crossingHeadings.map(() => '')]];
    if (first) rows.unshift([...csvSnapshot(first), ...metadata.map(() => ''), crossing.aWins, boundary.lower, boundary.upper]);
    content = formatCsv([...csvHeadings, ...metadata.map(([name]) => name), ...crossingHeadings], rows);
  } else {
    const plan = [...runDetails, ['Input columns', formatPairColumns(columns)], ...versions, ...scoring,
      ['Planned checks', `Every ${stride} disagreements through ${horizon}, including the final check`],
      ['Checks observed in full file', `${observed.rows.length} of ${looks.length}`]];
    if (allowDuplicates) plan.push(['Repeated case IDs allowed', 'Yes']);
    const hasCaseId = Boolean(first?.caseId);
    const headings = ['Summary', 'Cases', ...(hasCaseId ? ['Case ID'] : []), 'Disagreements',
      'A successes', 'B successes', 'A minus B (pp)'];
    const rows = (first ? [first, full] : [full]).map(({ label, count, caseId, disagreements, a, aRate, b, bRate, difference }) =>
      [label, count, ...(hasCaseId ? [caseId] : []), disagreements, `${a} (${aRate}%)`, `${b} (${bRate}%)`, difference]);
    const cutoff = crossing ? `The first crossing was at check ${lookIndex + 1} of ${looks.length} planned. `
      + `A won ${crossing.aWins} of ${crossing.n} disagreements at the first crossing. `
      + `The cutoff was A wins at most ${boundary.lower} or at least ${boundary.upper} of the ${crossing.n} disagreements.` : '';
    content = ['# Paired replay report', conclusion, markdownTable(['Run details', 'Value'], plan),
      markdownTable(headings, rows), first && !hasCaseId ? 'The input has no case IDs.' : '', cutoff,
      'Rates use the case count in each row. Differences are in percentage points. The full file includes cases after a crossing. '
      + 'Use the rule and check schedule chosen before seeing outcomes.']
      .filter(Boolean).join('\n\n') + '\n';
  }
  try {
    await writeFile(output, content, { encoding: 'utf8', flag: 'wx' });
  } catch (error) {
    if (error.code === 'EEXIST') throw new Error(`Report ${JSON.stringify(output)} already exists. Choose a new file name.`);
    throw new Error(`Cannot write report ${JSON.stringify(output)} (${error.code}). Choose a writable folder that exists.`, { cause: error });
  }
  console.log(`${ruleName}: ${conclusion}`);
  console.log(`Wrote report to ${output}`);
}
