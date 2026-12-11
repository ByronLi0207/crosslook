import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { link, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { basename, dirname, extname, join } from 'node:path';
import { parseArgs } from 'node:util';
import {
  audit, decodeCsvBytes, DEFAULT_CONFIG, MAX_PAIRS, noCrossingStatus, parseWholeNumber, POLICY_LABELS,
  readCsvFields, replay, scaleDecimal, spreadsheetCsv,
} from '../docs/engine.mjs';

const MAX_BYTES = 4 * 1024 * 1024;
const REQUIRED_COLUMNS = ['time', 'part', 'reference', 'b', 'a'];
const DEFAULT_COLUMNS = {
  time: 'qa_completed_utc', part: 'serial_no', reference: 'metrology_burr_um', b: 'vision_v27_burr_um', a: 'vision_v28_burr_um',
  line: 'line', shift: 'shift', item: 'sku',
};
const NUMBER = /^\+?(?:(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d*)?|\.\d+)$/;
const HELP = `Usage: node scripts/vision-pairs.mjs <inspection.csv> --threshold-um <value> --output <file> [--mapping <columns.json>]

Score both versions against the metrology result. Measurements at or above the threshold are rejects.
The template uses A for v2.8 and B for v2.7.
Use --errors with the template columns to write error counts and parts instead of paired scores.
Use --mapping to name your time, part, reference, a, and b CSV headers in a JSON object.
Use --grouped with line and shift columns for a review of error counts and parts.
Use --a-name <name> and --b-name <name> to label the versions.
With --grouped and both version names, use --handoff for one file with run details, counts, and parts.
To check A by line and shift in that file, give all three limits:
  --max-missed-reject-pct <0-100> --max-false-reject-pct <0-100> --min-reference-parts <n>
For a planned replay, give both version names and these options:
  --rule <fixed|naive|spending|anytime> --horizon <n> --stride <n> [--alpha <decimal>]
Add lot and item to the mapping to keep those keys. The false-positive target defaults to 0.05.
With a grouped .csv output, errors go in a separate -parts.csv file by default.
Choose a new .csv output path, or a new .md path with --errors or --grouped.`;

function headerKey(value) {
  return value.trim().toLowerCase().replace(/\s+/g, '_');
}

async function readMapping(path, required) {
  try {
    const bytes = await readFile(path);
    const columns = JSON.parse(decodeCsvBytes(bytes));
    if (!columns || typeof columns !== 'object' || Array.isArray(columns)) {
      throw new Error('Use a JSON object with a CSV header name for each field.');
    }
    const seen = new Set();
    for (const [key, value] of Object.entries(columns)) {
      if (!Object.hasOwn(DEFAULT_COLUMNS, key) && key !== 'lot') {
        throw new Error(`Unknown field ${JSON.stringify(key)}. Use time, part, reference, a, b, line, shift, lot, or item.`);
      }
      if (typeof value !== 'string' || !value.trim() || /[\r\n]/.test(value)) {
        throw new Error(`Set ${key} to a nonblank CSV header name on one line.`);
      }
      const name = headerKey(value);
      if (seen.has(name)) throw new Error(`Header ${JSON.stringify(value)} is used more than once. Map each field to a different column.`);
      seen.add(name);
    }
    for (const key of required) {
      if (!Object.hasOwn(columns, key)) throw new Error(`Add the ${key} field with its CSV header name.`);
    }
    return { names: columns, sha256: createHash('sha256').update(bytes).digest('hex') };
  } catch (error) {
    const detail = error.code ? `Could not read the column mapping (${error.code}). Check the file name and permissions.` : error.message;
    throw new Error(`${JSON.stringify(path)}: ${detail}`);
  }
}

function readFields(line, location) {
  return readCsvFields(line, column => new Error(
    `${location(column)}: malformed CSV field. Keep fields on one line and double quotes inside quoted fields.`
  ));
}

function micrometers(field, location) {
  const value = field.trim();
  if (!NUMBER.test(value)) {
    throw new Error(`${location}: enter a nonnegative number in µm with a decimal point. Quote numbers with thousands separators in CSV.`);
  }
  try {
    return scaleDecimal(value.replaceAll(',', ''));
  } catch (error) {
    throw new Error(`${location}: ${error.message}`);
  }
}

function reachesThreshold(amount, threshold) {
  const amountWhole = amount.split('.')[0].length;
  const thresholdWhole = threshold.split('.')[0].length;
  // Once the whole parts have equal length, canonical decimal text sorts by magnitude.
  return amountWhole === thresholdWhole ? amount >= threshold : amountWhole > thresholdWhole;
}

function readTime(field, location) {
  const input = field.trim();
  const date = /^(?:(\d{4})[-/](\d{1,2})[-/](\d{1,2})|(\d{1,2})\/(\d{1,2})\/(\d{4}))(?=$|[T ])/i.exec(input);
  const time = /^(?:[T ](\d{1,2}):(\d{2})(?::(\d{2})(?:\.(\d{1,9}))?)?(Z|[+-]\d{2}:?\d{2})?)?$/i
    .exec(date ? input.slice(date[0].length) : 'invalid');
  const invalid = `${location}: invalid QA completion date. Use ISO time, YYYY-MM-DD, or M/D/YYYY with optional 24-hour time.`;
  if (!time) throw new Error(invalid);
  const [, year, month, day, usMonth, usDay, usYear] = date;
  const [, hours = '00', minutes = '00', seconds = '00', fraction = '', zone = 'Z'] = time;
  const calendarDate = `${year ?? usYear}-${(month ?? usMonth).padStart(2, '0')}-${(day ?? usDay).padStart(2, '0')}`;
  const calendar = new Date(`${calendarDate}T00:00:00Z`);
  if (!Number.isFinite(+calendar) || !calendar.toISOString().startsWith(calendarDate)
      || Number(hours) > 23 || Number(minutes) > 59 || Number(seconds) > 59) {
    throw new Error(invalid);
  }
  const epochMs = Date.parse(`${calendarDate}T${hours.padStart(2, '0')}:${minutes}:${seconds}${zone}`);
  if (!Number.isFinite(epochMs)) throw new Error(invalid);
  const utcTime = new Date(epochMs).toISOString().replace(/\.000Z$/, fraction ? `.${fraction}Z` : 'Z');
  return { epochMs, nanoseconds: Number(fraction.padEnd(9, '0')), utcTime };
}

function readInspections(csv, threshold, { names, required, mapped, grouped }) {
  const lines = csv.split(/\r\n|\r|\n/);
  const headerIndex = lines.findIndex(line => line.trim());
  if (headerIndex === -1) throw new Error('Line 1, column 1: add the inspection CSV header and at least one part.');
  const headerLocation = column => `Line ${headerIndex + 1}, column ${column + 1}`;
  const headers = readFields(lines[headerIndex], headerLocation).map(headerKey);
  const columns = Object.fromEntries(Object.entries(names).map(([key, original]) => {
    const name = headerKey(original);
    const column = headers.indexOf(name);
    if (column === -1 && (mapped || required.includes(key))) {
      const fix = mapped ? `Add the ${JSON.stringify(original)} column or update the ${key} field in --mapping.` : `Add the ${name} column.`;
      throw new Error(`${headerLocation(headers.length)}: missing required header. ${fix}`);
    }
    const duplicate = headers.indexOf(name, column + 1);
    if (column !== -1 && duplicate !== -1) {
      throw new Error(`${headerLocation(duplicate)} (${name}): duplicate header. Keep one ${name} column.`);
    }
    return [key, column];
  }));

  const parts = [];
  const partLines = new Map();
  for (let index = headerIndex + 1; index < lines.length; index++) {
    if (!lines[index].trim()) continue;
    const line = index + 1;
    const location = column => `Line ${line}, column ${column + 1}${headers[column] ? ` (${headers[column]})` : ''}`;
    const fields = readFields(lines[index], location);
    if (fields.length < headers.length) {
      throw new Error(`${location(fields.length)}: missing field. Add the ${headers[fields.length]} value and separate fields with commas.`);
    }
    if (fields.length > headers.length) {
      throw new Error(`${location(headers.length)}: extra field. Quote text or numbers with commas.`);
    }
    if (parts.length === MAX_PAIRS) throw new Error(`${location(0)}: use at most ${MAX_PAIRS} parts.`);

    const partId = fields[columns.part];
    const partLocation = location(columns.part);
    if (!partId.trim()) throw new Error(`${partLocation}: missing part ID. Enter the original part ID.`);
    if (partLines.has(partId)) {
      throw new Error(`${partLocation}: duplicate part ID ${JSON.stringify(partId)} (first seen on line ${partLines.get(partId)}). Keep one inspection per part.`);
    }
    partLines.set(partId, line);
    if (grouped) {
      for (const key of ['line', 'shift']) {
        const column = columns[key];
        if (!fields[column].trim()) throw new Error(`${location(column)}: missing ${key}. Enter the original ${key}.`);
      }
    }
    const time = readTime(fields[columns.time], location(columns.time));
    const [reference, b, a] = ['reference', 'b', 'a'].map(key => micrometers(fields[columns[key]], location(columns[key])));
    const reject = reachesThreshold(reference, threshold);
    parts.push({
      ...time, partId, reference, a, b, reject,
      aCorrect: reachesThreshold(a, threshold) === reject, bCorrect: reachesThreshold(b, threshold) === reject,
      line: fields[columns.line], shift: fields[columns.shift], sku: fields[columns.item], lot: fields[columns.lot],
    });
  }
  if (!parts.length) throw new Error(`Line ${headerIndex + 2}, column 1: add at least one inspected part.`);
  return parts.sort((a, b) => a.epochMs - b.epochMs || a.nanoseconds - b.nanoseconds);
}

function markdownTable(header, rows) {
  const row = cells => `| ${cells.map(value => String(value ?? '')
    .replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('|', '&#124;')
    .replace(/[\\`*_\[\]~]/g, '\\$&')).join(' | ')} |`;
  return [row(header), row(header.map(() => '---')), ...rows.map(row)].join('\n');
}

function qualityFile(parts, threshold, markdown) {
  const rejects = parts.filter(part => part.reject).length;
  const passes = parts.length - rejects;
  const groups = [['v2.8', 'a'], ['v2.7', 'b']].map(([version, score]) => {
    const errors = parts.filter(part => !part[`${score}Correct`]);
    const missed = errors.filter(part => part.reject);
    const falseRejects = errors.filter(part => !part.reject);
    return { version, score, missed, falseRejects };
  });
  const summaryHeader = ['Vision version', 'Error', 'Error count', 'Reference group size'];
  const partHeader = ['Part ID', 'Line', 'Shift', 'SKU', 'QA completed (UTC)', 'Metrology (µm)', 'Vision result (µm)'];
  const summary = [], detail = [], conclusions = [];
  for (const { version, score, missed, falseRejects } of groups) {
    conclusions.push(`${version} missed ${missed.length} of ${rejects} rejects and falsely rejected ${falseRejects.length} of ${passes} passes`);
    for (const [error, items, denominator] of [['Missed reject', missed, rejects], ['False reject', falseRejects, passes]]) {
      summary.push([version, error, items.length, denominator]);
      for (const part of items) {
        detail.push([version, error, part.partId, part.line, part.shift, part.sku, part.utcTime, part.reference, part[score]]);
      }
    }
  }
  const conclusion = `${conclusions.join('. ')} at ${threshold} µm.`;
  if (markdown) {
    const summaryTable = markdownTable(summaryHeader, summary);
    const details = detail.length ? markdownTable([...summaryHeader.slice(0, 2), ...partHeader], detail) : 'No parts to review.';
    const content = `# Vision inspection errors\n\n${conclusion}\n\nReject at or above ${threshold} µm. The metrology result sets the reference group.\n\n${summaryTable}\n\n## Parts to review\n\n${details}\n`;
    return { content, conclusion };
  }
  const header = ['Row type', ...summaryHeader, 'Reject threshold (µm)', ...partHeader];
  const summaryRows = summary.map(row => ['Summary', ...row, threshold, ...partHeader.map(() => '')]);
  const partRows = detail.map(([version, error, ...part]) => ['Part', version, error, '', '', threshold, ...part]);
  return { content: spreadsheetCsv([header, ...summaryRows, ...partRows]), conclusion };
}

const PLAN_OPTIONS = ['rule', 'horizon', 'stride', 'alpha'];
const VERSION_OPTIONS = ['a-name', 'b-name'];
const LIMIT_OPTIONS = ['max-missed-reject-pct', 'max-false-reject-pct', 'min-reference-parts'];

function groupedPlan(values, handoff) {
  const hasPlan = PLAN_OPTIONS.some(name => values[name] !== undefined);
  if (hasPlan && !Object.hasOwn(POLICY_LABELS, values.rule)) {
    throw new Error(`--grouped needs --rule with one of ${Object.keys(POLICY_LABELS).join(', ')}.`);
  }
  for (const name of VERSION_OPTIONS) {
    if (!hasPlan && !handoff && values[name] === undefined) continue;
    if (!values[name]?.trim() || /[\r\n]/.test(values[name])) {
      throw new Error(`--${name} requires a nonblank version name on one line.`);
    }
  }
  if (!hasPlan) return null;
  if (values.horizon === undefined || values.stride === undefined) {
    throw new Error('--grouped needs --horizon and --stride. Use the check schedule chosen before reviewing outcomes.');
  }
  return audit({
    horizon: parseWholeNumber(values.horizon, 'Horizon'),
    stride: parseWholeNumber(values.stride, 'Look stride'),
    alpha: values.alpha ?? DEFAULT_CONFIG.alpha,
  });
}

function monthlyLimits(values) {
  const [missedOption, falseOption, minimumOption] = LIMIT_OPTIONS;
  if (!LIMIT_OPTIONS.some(name => values[name] !== undefined)) return null;
  if (LIMIT_OPTIONS.some(name => values[name] === undefined)) {
    throw new Error(`Give all three limits together: ${LIMIT_OPTIONS.map(name => `--${name}`).join(', ')}.`);
  }
  const percent = name => {
    const message = `--${name}: enter a percentage from 0 to 100 with a decimal point if needed.`;
    let exact;
    try {
      exact = scaleDecimal(values[name].trim());
    } catch (error) {
      throw new Error(`${message} ${error.message}`);
    }
    if (exact.startsWith('-') || (exact !== '100' && reachesThreshold(exact, '100'))) {
      throw new Error(message);
    }
    return exact;
  };
  const minimum = values[minimumOption].trim();
  if (!/^\d+$/.test(minimum) || Number(minimum) < 1 || Number(minimum) > MAX_PAIRS) {
    throw new Error(`--${minimumOption}: enter a whole number from 1 to ${MAX_PAIRS}.`);
  }
  return { missed: percent(missedOption), falseReject: percent(falseOption), minimum: Number(minimum) };
}

function decimalPlaces(value) {
  return value.split('.')[1]?.length ?? 0;
}

function decimalUnits(value, places) {
  return BigInt(value.replace('.', '') + '0'.repeat(places - decimalPlaces(value)));
}

function aboveLimit(count, total, limit) {
  const places = decimalPlaces(limit);
  // Compare the observed fraction to the supplied decimal exactly, including equality.
  return BigInt(count * 100) * 10n ** BigInt(places) > BigInt(total) * decimalUnits(limit, places);
}

function checkLimits(row, limits) {
  const findings = [];
  if (aboveLimit(row.aMissed, row.rejects, limits.missed)) findings.push('Missed reject limit exceeded');
  if (aboveLimit(row.aFalse, row.passes, limits.falseReject)) findings.push('False reject limit exceeded');
  if (row.rejects < limits.minimum) findings.push('Too few reference rejects');
  if (row.passes < limits.minimum) findings.push('Too few reference passes');
  return findings.join(', ') || 'Within limits';
}

function thresholdDistance(reference, threshold) {
  const places = Math.max(decimalPlaces(reference), decimalPlaces(threshold));
  const difference = decimalUnits(reference, places) - decimalUnits(threshold, places);
  const digits = String(difference < 0n ? -difference : difference).padStart(places + 1, '0');
  if (!places) return digits;
  const fraction = digits.slice(-places).replace(/0+$/, '');
  return digits.slice(0, -places) + (fraction ? `.${fraction}` : '');
}

async function codeHash() {
  const sources = await Promise.all([
    readFile(new URL(import.meta.url)), readFile(new URL('../docs/engine.mjs', import.meta.url)),
  ]);
  return createHash('sha256').update(sources[0]).update('\0').update(sources[1]).digest('hex');
}

function countErrors(totals, part) {
  if (part.reject) {
    totals.rejects++;
    totals.aMissed += Number(!part.aCorrect);
    totals.bMissed += Number(!part.bCorrect);
  } else {
    totals.passes++;
    totals.aFalse += Number(!part.aCorrect);
    totals.bFalse += Number(!part.bCorrect);
  }
}

async function groupedFile({ parts, threshold, input, mapping, values, design, markdown, handoff }) {
  const newTotals = () => ({ rejects: 0, aMissed: 0, bMissed: 0, passes: 0, aFalse: 0, bFalse: 0 });
  const full = newTotals();
  const groups = new Map();
  const errors = [];
  for (const part of parts) {
    const { line, shift, aCorrect, bCorrect } = part;
    const groupKey = JSON.stringify([line, shift]);
    if (!groups.has(groupKey)) groups.set(groupKey, { line, shift, ...newTotals() });
    countErrors(groups.get(groupKey), part);
    countErrors(full, part);
    if (!aCorrect || !bCorrect) {
      const vision = aCorrect ? 'B' : bCorrect ? 'A' : 'A and B';
      errors.push({ ...part, result: part.reject ? 'Missed reject' : 'False reject', vision,
        readings: [part.reference, part.a, part.b].join(' / ') });
    }
  }

  const { rule, 'a-name': aName, 'b-name': bName } = values;
  const observed = design && replay(parts.map(part => [Number(part.aCorrect), Number(part.bCorrect), part.partId]), design);
  const crossing = observed?.firstCrossings[rule];
  let status = '';
  if (crossing) {
    const vision = crossing.aWins * 2 > crossing.n ? 'A' : 'B';
    status = `First crossing favors ${vision} at data pair ${crossing.pairIndex}.`;
  } else if (observed) {
    status = `${noCrossingStatus(rule, observed.rows.length, observed.monitored === design.config.horizon)}.`;
  }
  const counts = `Full file: A missed ${full.aMissed} of ${full.rejects} rejects and falsely rejected ${full.aFalse} of ${full.passes} passes. `
    + `B missed ${full.bMissed} of ${full.rejects} rejects and falsely rejected ${full.bFalse} of ${full.passes} passes.`;
  const limits = handoff?.limits;
  let decision;
  if (limits) {
    let flagged = 0;
    for (const row of groups.values()) {
      row.limitCheck = checkLimits(row, limits);
      if (row.limitCheck !== 'Within limits') flagged++;
    }
    decision = flagged
      ? `Hold for review: ${flagged} of ${groups.size} line and shift groups flagged.`
      : `Within limits: all ${groups.size} line and shift groups meet A's limits and sample minimum.`;
  }
  const conclusion = [decision, design && `${POLICY_LABELS[rule]}: ${status}`, counts].filter(Boolean).join(' ');

  const line = ['Line', 'line'];
  const shift = ['Shift', 'shift'];
  const keys = [['Part ID', 'partId'], line, shift, ['Lot', 'lot'], ['Item', 'sku']];
  const errorFields = [['Error', 'result'], ['Vision', 'vision']];
  const summaryRows = [{ line: 'Full file', ...full }, ...groups.values()];
  const table = (render, rows, fields) => {
    const headings = fields.map(([label]) => label);
    const values = rows.map(row => fields.map(([, key]) => row[key]));
    return render(headings, values);
  };
  const traceFields = rows => keys.filter(([, key]) => rows.some(row => row[key]));
  const detailFields = [...traceFields(errors), ...errorFields];
  const summaryFields = [line, shift,
    ['Reference rejects', 'rejects'], ['A missed rejects', 'aMissed'], ['B missed rejects', 'bMissed'],
    ['Reference passes', 'passes'], ['A false rejects', 'aFalse'], ['B false rejects', 'bFalse']];
  const limitField = ['A limit check', 'limitCheck'];
  if (limits) summaryFields.push(limitField);
  if (!markdown && !handoff) {
    const csvTable = (headings, rows) => spreadsheetCsv([headings, ...rows]);
    const content = table(csvTable, summaryRows, summaryFields);
    const details = errors.length ? table(csvTable, errors, [...detailFields, ['Readings (reference / A / B in µm)', 'readings']]) : null;
    return { content, details, conclusion };
  }

  const { version } = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'));
  const settings = [
    ['Input file', basename(input)],
    ...(handoff ? [['Input SHA-256', handoff.inputSha]] : []),
    ...(mapping || handoff ? [['Column mapping', mapping ? basename(mapping) : 'Built-in columns']] : []),
    ...(handoff?.mappingSha ? [['Mapping SHA-256', handoff.mappingSha]] : []),
    ['Crosslook version', version],
    ...(handoff ? [['Code SHA-256', await codeHash()]] : []),
    ...(aName ? [['A version', aName.trim()]] : []),
    ...(bName ? [['B version', bName.trim()]] : []),
    ['Reject threshold', `At or above ${threshold} µm (micrometers). Metrology sets the reference.`],
  ];
  if (limits) {
    settings.push(
      ['A missed reject limit', `${limits.missed}% of reference rejects`],
      ['A false reject limit', `${limits.falseReject}% of reference passes`],
      ['Minimum per line and shift', `${limits.minimum} reference rejects and ${limits.minimum} reference passes`],
    );
  }
  if (design) {
    const { config: { alpha, stride, horizon }, looks } = design;
    settings.push(
      ['Rule', POLICY_LABELS[rule]], ['False-positive target (%)', scaleDecimal(alpha, 2)],
      ['Planned checks', `Every ${stride} disagreements through ${horizon}, including the final check`],
      ['Checks observed in full file', `${observed.rows.length} of ${looks.length}`],
    );
  }
  const crossingPart = crossing && parts[crossing.pairIndex - 1];
  const replayDetail = crossing ? `${status} Check ${design.looks.indexOf(crossing.n) + 1} of ${design.looks.length} planned. `
    + `A won ${crossing.aWins} of ${crossing.n} disagreements at the crossing.` : status;
  if (!markdown) {
    const csvRows = (headings, rows) => [headings, ...rows];
    const rows = [['Run details', 'Value'], ['Conclusion', decision ?? counts], ...settings];
    if (replayDetail) rows.push(['Replay result', replayDetail]);
    if (crossingPart) {
      for (const [label, key] of traceFields([crossingPart])) rows.push([`Crossing ${label.toLowerCase()}`, crossingPart[key]]);
    }
    rows.push([], ...table(csvRows, summaryRows, summaryFields));
    if (errors.length) {
      const readings = [['Reference reading', 'reference'], ['A reading', 'a'], ['B reading', 'b'],
        ['Reference distance to threshold', 'distance']];
      const details = errors.map(part => ({ ...part, distance: thresholdDistance(part.reference, threshold) }));
      rows.push([], ...table(csvRows, details, [...detailFields, ...readings]));
    }
    return { content: spreadsheetCsv(rows), conclusion };
  }
  const limitHeadings = limits ? [limitField[0]] : [];
  const summary = markdownTable(['Line', 'Shift', 'A missed rejects', 'B missed rejects', 'A false rejects', 'B false rejects', ...limitHeadings],
    summaryRows.map(row => [row.line, row.shift, `${row.aMissed} / ${row.rejects}`, `${row.bMissed} / ${row.rejects}`,
      `${row.aFalse} / ${row.passes}`, `${row.bFalse} / ${row.passes}`, ...(limits ? [row.limitCheck] : [])]));
  const partsToReview = errors.length
    ? 'Readings are in reference, A, B order.\n\n'
      + table(markdownTable, errors, [...detailFields, ['Readings (µm)', 'readings']])
    : 'No parts to review.';
  const title = design ? '# Vision inspection sign-off' : '# Vision inspection review';
  const content = [title, decision, markdownTable(['Run details', 'Value'], settings),
    replayDetail, crossingPart && table(markdownTable, [crossingPart], traceFields([crossingPart])), summary,
    'Missed rejects are out of reference rejects. False rejects are out of reference passes. A zero denominator means there were no reference parts of that type.',
    `## Parts to review\n\n${partsToReview}`].filter(Boolean).join('\n\n') + '\n';
  return { content, conclusion };
}

async function writeOutputs(outputs) {
  const scratch = await mkdtemp(join(dirname(outputs[0][0]), '.crosslook-vision-'));
  const staged = [];
  const written = [];
  try {
    for (const [output, content] of outputs) {
      const temp = join(scratch, String(staged.length));
      await writeFile(temp, content);
      staged.push([temp, output]);
    }
    for (const [temp, output] of staged) {
      await link(temp, output);
      written.push(output);
    }
  } catch (error) {
    for (const output of written) await rm(output, { force: true });
    throw error;
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
}

async function main() {
  const { values, positionals } = parseArgs({ allowPositionals: true, options: {
    'threshold-um': { type: 'string' }, output: { type: 'string' }, errors: { type: 'boolean' }, help: { type: 'boolean' },
    mapping: { type: 'string' }, grouped: { type: 'boolean' }, rule: { type: 'string' },
    horizon: { type: 'string' }, stride: { type: 'string' }, alpha: { type: 'string' },
    'a-name': { type: 'string' }, 'b-name': { type: 'string' },
    handoff: { type: 'boolean' }, 'max-missed-reject-pct': { type: 'string' },
    'max-false-reject-pct': { type: 'string' }, 'min-reference-parts': { type: 'string' },
  } });
  if (values.help) {
    console.log(HELP);
    return;
  }
  if (positionals.length !== 1 || !values.output || values['threshold-um'] === undefined) {
    throw new Error(`Give one inspection CSV, --threshold-um and --output.\n${HELP}`);
  }
  const { grouped, errors, mapping } = values;
  if (errors && (grouped || mapping !== undefined)) throw new Error('Use --grouped instead of --errors for a mapped or grouped report.');
  if (!grouped && (values.handoff || LIMIT_OPTIONS.some(name => values[name] !== undefined))) {
    throw new Error('Use --grouped with --handoff or the monthly limits.');
  }
  if (!grouped && [...PLAN_OPTIONS, ...VERSION_OPTIONS].some(name => values[name] !== undefined)) {
    throw new Error('Use --grouped with version names and replay settings.');
  }
  const extension = extname(values.output);
  const suffix = extension.toLowerCase();
  const markdown = suffix === '.md' && (errors || grouped);
  if (suffix !== '.csv' && !markdown) throw new Error('Use a .csv output path, or a .md path with --errors or --grouped.');
  const input = positionals[0];
  const threshold = micrometers(values['threshold-um'], '--threshold-um');
  const limits = monthlyLimits(values);
  const handoff = (values.handoff || limits) ? { limits } : null;
  const design = grouped ? groupedPlan(values, handoff) : null;
  const required = grouped ? [...REQUIRED_COLUMNS, 'line', 'shift'] : REQUIRED_COLUMNS;
  const mapped = mapping !== undefined;
  const { names, sha256: mappingSha } = mapped ? await readMapping(mapping, required)
    : { names: grouped ? { ...DEFAULT_COLUMNS, lot: 'lot' } : DEFAULT_COLUMNS };
  let parts;
  try {
    const inputInfo = await stat(input);
    if (!inputInfo.isFile() || inputInfo.size > MAX_BYTES) throw new Error('Use a regular UTF-8 CSV no larger than 4 MiB.');
    const chunks = [];
    for await (const chunk of createReadStream(input, { end: MAX_BYTES })) chunks.push(chunk);
    const bytes = Buffer.concat(chunks);
    if (bytes.length > MAX_BYTES) throw new Error('Save a UTF-8 CSV no larger than 4 MiB.');
    parts = readInspections(decodeCsvBytes(bytes), threshold, { names, required, mapped, grouped });
    if (handoff) {
      handoff.inputSha = createHash('sha256').update(bytes).digest('hex');
      handoff.mappingSha = mappingSha;
    }
  } catch (error) {
    const detail = error.code ? `Could not read the CSV (${error.code}). Check the file name and permissions.` : error.message;
    throw new Error(`${JSON.stringify(input)}: ${detail}`);
  }
  let report;
  if (grouped) {
    report = await groupedFile({ parts, threshold, input, mapping, values, design, markdown, handoff });
  } else if (errors) {
    report = qualityFile(parts, threshold, markdown);
  } else {
    report = {
      content: spreadsheetCsv([['case_id', 'a', 'b'], ...parts.map(part => [part.partId, Number(part.aCorrect), Number(part.bCorrect)])]),
      conclusion: `Scored ${parts.length} parts at a reject threshold of ${threshold} µm.`,
    };
  }
  const { content, details, conclusion } = report;
  const outputs = [[values.output, content]];
  if (details) outputs.push([`${values.output.slice(0, -extension.length)}-parts${extension}`, details]);
  try {
    await writeOutputs(outputs);
  } catch (error) {
    const path = JSON.stringify(error.dest ?? values.output);
    if (error.code === 'EEXIST') throw new Error(`${path} already exists. Choose a new output file.`);
    throw new Error(`${path}: could not write the file (${error.code}). Check the output path and permissions.`);
  }
  console.log(conclusion);
  for (const [path] of outputs) console.log(`Wrote ${path}`);
}

try {
  await main();
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
