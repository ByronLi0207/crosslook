import { createReadStream } from 'node:fs';
import { link, mkdtemp, rm, stat, writeFile } from 'node:fs/promises';
import { dirname, extname, join } from 'node:path';
import { parseArgs } from 'node:util';
import { decodeCsvBytes, MAX_PAIRS, scaleDecimal } from '../docs/engine.mjs';

const MAX_BYTES = 4 * 1024 * 1024;
const REQUIRED = ['qa_completed_utc', 'serial_no', 'metrology_burr_um', 'vision_v27_burr_um', 'vision_v28_burr_um'];
const NUMBER = /^\+?(?:(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d*)?|\.\d+)$/;
const HELP = `Usage: node scripts/vision-pairs.mjs <inspection.csv> --threshold-um <value> --output <file> [--errors]

Score A (v2.8) and B (v2.7) against the metrology result. Measurements at or above the threshold are rejects.
Use --errors to write denominators, error counts, and the original parts to review instead of paired scores.
Choose a new .csv output path, or a new .md path with --errors for Markdown.`;

function readFields(line, location) {
  const fields = [];
  const pattern = /(?:[ \t]*"((?:[^"]|"")*)"[ \t]*|([^",]*))(,|$)/y;
  while (true) {
    const match = pattern.exec(line);
    if (!match) {
      throw new Error(`${location(fields.length)}: malformed CSV field. Keep fields on one line and double quotes inside quoted fields.`);
    }
    fields.push(match[1]?.replaceAll('""', '"') ?? match[2]);
    if (!match[3]) return fields;
  }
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

function readInspections(csv, threshold) {
  const lines = csv.split(/\r\n|\r|\n/);
  const headerIndex = lines.findIndex(line => line.trim());
  if (headerIndex === -1) throw new Error('Line 1, column 1: add the inspection CSV header and at least one part.');
  const headerLocation = column => `Line ${headerIndex + 1}, column ${column + 1}`;
  const headers = readFields(lines[headerIndex], headerLocation)
    .map(field => field.trim().toLowerCase().replace(/\s+/g, '_'));
  const columns = Object.fromEntries([...REQUIRED, 'line', 'shift', 'sku'].map(name => {
    const column = headers.indexOf(name);
    if (column === -1 && REQUIRED.includes(name)) {
      throw new Error(`${headerLocation(headers.length)}: missing required header. Add the ${name} column.`);
    }
    const duplicate = headers.indexOf(name, column + 1);
    if (column !== -1 && duplicate !== -1) {
      throw new Error(`${headerLocation(duplicate)} (${name}): duplicate header. Keep one ${name} column.`);
    }
    return [name, column];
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

    const partId = fields[columns.serial_no];
    const partLocation = location(columns.serial_no);
    if (!partId.trim()) throw new Error(`${partLocation}: missing part ID. Enter the original part ID.`);
    if (partLines.has(partId)) {
      throw new Error(`${partLocation}: duplicate part ID ${JSON.stringify(partId)} (first seen on line ${partLines.get(partId)}). Keep one inspection per part.`);
    }
    partLines.set(partId, line);
    const time = readTime(fields[columns.qa_completed_utc], location(columns.qa_completed_utc));
    const [reference, b, a] = REQUIRED.slice(2).map(name => micrometers(fields[columns[name]], location(columns[name])));
    const reject = reachesThreshold(reference, threshold);
    parts.push({
      ...time, partId, reference, a, b, reject,
      aCorrect: reachesThreshold(a, threshold) === reject, bCorrect: reachesThreshold(b, threshold) === reject,
      line: fields[columns.line], shift: fields[columns.shift], sku: fields[columns.sku],
    });
  }
  if (!parts.length) throw new Error(`Line ${headerIndex + 2}, column 1: add at least one inspected part.`);
  return parts.sort((a, b) => a.epochMs - b.epochMs || a.nanoseconds - b.nanoseconds);
}

function csvField(value) {
  const text = String(value ?? '');
  return /[",\r\n]|^\s|\s$/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
}

function csvFile(rows) {
  return '\uFEFF' + rows.map(row => row.map(csvField).join(',')).join('\r\n') + '\r\n';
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
  return { content: csvFile([header, ...summaryRows, ...partRows]), conclusion };
}

async function writeOutput(output, content) {
  const scratch = await mkdtemp(join(dirname(output), '.crosslook-vision-'));
  try {
    const temp = join(scratch, 'output');
    await writeFile(temp, content);
    await link(temp, output);
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
}

async function main() {
  const { values, positionals } = parseArgs({ allowPositionals: true, options: {
    'threshold-um': { type: 'string' }, output: { type: 'string' }, errors: { type: 'boolean' }, help: { type: 'boolean' },
  } });
  if (values.help) {
    console.log(HELP);
    return;
  }
  if (positionals.length !== 1 || !values.output || values['threshold-um'] === undefined) {
    throw new Error(`Give one inspection CSV, --threshold-um and --output.\n${HELP}`);
  }
  const suffix = extname(values.output).toLowerCase();
  const markdown = values.errors && suffix === '.md';
  if (suffix !== '.csv' && !markdown) throw new Error('Use a .csv output path, or a .md path with --errors.');
  const input = positionals[0];
  const threshold = micrometers(values['threshold-um'], '--threshold-um');
  let parts;
  try {
    const inputInfo = await stat(input);
    if (!inputInfo.isFile() || inputInfo.size > MAX_BYTES) throw new Error('Use a regular UTF-8 CSV no larger than 4 MiB.');
    const chunks = [];
    for await (const chunk of createReadStream(input, { end: MAX_BYTES })) chunks.push(chunk);
    const bytes = Buffer.concat(chunks);
    if (bytes.length > MAX_BYTES) throw new Error('Save a UTF-8 CSV no larger than 4 MiB.');
    parts = readInspections(decodeCsvBytes(bytes), threshold);
  } catch (error) {
    const detail = error.code ? `Could not read the CSV (${error.code}). Check the file name and permissions.` : error.message;
    throw new Error(`${JSON.stringify(input)}: ${detail}`);
  }
  const { content, conclusion } = values.errors
    ? qualityFile(parts, threshold, markdown)
    : {
      content: csvFile([['case_id', 'a', 'b'], ...parts.map(part => [part.partId, Number(part.aCorrect), Number(part.bCorrect)])]),
      conclusion: `Scored ${parts.length} parts at a reject threshold of ${threshold} µm.`,
    };
  try {
    await writeOutput(values.output, content);
  } catch (error) {
    const path = JSON.stringify(values.output);
    if (error.code === 'EEXIST') throw new Error(`${path} already exists. Choose a new output file.`);
    throw new Error(`${path}: could not write the file (${error.code}). Check the output path and permissions.`);
  }
  console.log(conclusion);
  console.log(`Wrote ${values.output}`);
}

try {
  await main();
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
