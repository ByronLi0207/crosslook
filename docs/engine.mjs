export const MAX_HORIZON = 1000;
export const MAX_PAIRS = 100000;
export const DEFAULT_CONFIG = Object.freeze({
  horizon: 100,
  stride: 1,
  alpha: 0.05,
  alternative: 0.6,
});

export const POLICY_LABELS = Object.freeze({
  fixed: 'Final look only',
  naive: 'Repeated peeking',
  spending: 'Alpha spending',
  anytime: 'Anytime-valid',
});

const POLICY_NAMES = Object.keys(POLICY_LABELS);
const MAX_DECIMAL_LENGTH = 2048;
const MAX_SIGNIFICANT_DIGITS = 128;
const MAX_DECIMAL_EXPONENT = 1000;
const probabilityPercent = new Intl.NumberFormat('en-US', {
  style: 'percent',
  maximumFractionDigits: 2,
  minimumFractionDigits: 2,
});

// Shift the decimal point without a binary64 conversion of string inputs.
export function scaleDecimal(value, places = 0) {
  const text = typeof value === 'number' && Number.isFinite(value) ? String(value) : value;
  if (typeof text !== 'string' || text.length > MAX_DECIMAL_LENGTH) {
    throw new RangeError(`Use a decimal literal of at most ${MAX_DECIMAL_LENGTH} characters.`);
  }
  const match = /^([+-]?)(?:(\d+)(?:\.(\d*))?|\.(\d+))(?:[eE]([+-]?\d+))?$/.exec(text);
  if (!match || match[0] !== text) throw new RangeError('Use a finite decimal literal.');
  const [, sign, whole = '', fractionWithWhole, fractionOnly, exponent = '0'] = match;
  const exponentValue = Number(exponent);
  if (!Number.isInteger(places) || Math.abs(places) > MAX_DECIMAL_EXPONENT
    || Math.abs(exponentValue) > MAX_DECIMAL_EXPONENT) {
    throw new RangeError(`Decimal exponents and shifts must be within ${MAX_DECIMAL_EXPONENT} of zero.`);
  }

  const fraction = fractionWithWhole ?? fractionOnly ?? '';
  const digits = (whole + fraction).replace(/^0+/, '');
  if (!digits.length) return '0';
  const significant = digits.replace(/0+$/, '');
  if (significant.length > MAX_SIGNIFICANT_DIGITS) {
    throw new RangeError(`Use at most ${MAX_SIGNIFICANT_DIGITS} significant decimal digits.`);
  }
  const point = digits.length - fraction.length + exponentValue + places;
  if (Math.abs(point - 1) > MAX_DECIMAL_EXPONENT) {
    throw new RangeError(`The decimal magnitude is outside the supported exponent range of ${MAX_DECIMAL_EXPONENT}.`);
  }

  const prefix = sign === '-' ? '-' : '';
  if (point <= 0) return `${prefix}0.${'0'.repeat(-point)}${significant}`;
  if (point >= significant.length) return prefix + significant.padEnd(point, '0');
  return `${prefix}${significant.slice(0, point)}.${significant.slice(point)}`;
}

function inputDecimal(value, label, places) {
  try {
    return scaleDecimal(value, places);
  } catch (error) {
    throw new RangeError(`${label} is invalid. ${error.message}`);
  }
}

export function parseWholeNumber(value, label) {
  const exact = inputDecimal(value, label);
  if (!/^[1-9]\d*$/.test(exact) || BigInt(exact) > BigInt(MAX_HORIZON)) {
    throw new RangeError(`${label} must be a whole number from 1 to ${MAX_HORIZON}.`);
  }
  return Number(exact);
}

export function parseAlternativeDecimal(value, places = 0) {
  const isPercent = places === -2;
  const label = isPercent ? 'Alternative A win rate' : 'Alternative A win probability';
  const exact = inputDecimal(value, label, places);
  if (exact !== '0' && exact !== '1' && !exact.startsWith('0.')) {
    const range = isPercent ? '0 to 100 percent' : '0 to 1';
    throw new RangeError(`${label} must be from ${range}.`);
  }
  return exact;
}

export function parseAlternativeRate(value, places = 0) {
  return Number(parseAlternativeDecimal(value, places));
}

function alternativeWeights(exact) {
  if (exact === '0') return { win: 0, loss: 1 };
  if (exact === '1') return { win: 1, loss: 0 };
  const digits = exact.slice(2);
  // Build the decimal complement before rounding either weight to binary64.
  const complement = (10n ** BigInt(digits.length) - BigInt(digits)).toString().padStart(digits.length, '0');
  return { win: Number(exact), loss: Number(`0.${complement}`) };
}

export function alternativeWeightNotice(value) {
  const exact = parseAlternativeDecimal(value);
  if (exact === '0' || exact === '1') return '';
  const { win, loss } = alternativeWeights(exact);
  if (win === 0 || loss === 0) {
    const rare = win === 0 ? 'A' : 'B';
    return `The alternative ${rare}-win weight underflows to 0 in binary64.`;
  }
  if (win === 1 || loss === 1) {
    const common = win === 1 ? 'A' : 'B';
    const rare = win === 1 ? 'B' : 'A';
    return `The alternative ${common}-win weight rounds to 1 in binary64. The ${rare}-win weight is converted independently from decimal.`;
  }
  return '';
}

export function formatProbability(value, endpoint) {
  if (value < 0.0001 && (value > 0 || endpoint === 'interior')) return '<0.01%';
  if (value > 0.9999 && (value < 1 || endpoint === 'interior')) return '>99.99%';
  return probabilityPercent.format(value);
}

function countInRange(name, value, minimum, maximum) {
  if (!Number.isInteger(value) || value < minimum || value > maximum) {
    throw new RangeError(`${name} must be a whole number from ${minimum} to ${maximum}.`);
  }
}

function validatedConfig({
  horizon = DEFAULT_CONFIG.horizon,
  stride = DEFAULT_CONFIG.stride,
  alpha = DEFAULT_CONFIG.alpha,
  alternative = DEFAULT_CONFIG.alternative,
} = {}) {
  countInRange('Horizon', horizon, 1, MAX_HORIZON);
  countInRange('Look stride', stride, 1, MAX_HORIZON);
  let alphaText;
  try {
    alphaText = scaleDecimal(alpha);
  } catch (error) {
    throw new RangeError(`Invalid alpha. ${error.message}`);
  }
  if (!alphaText.startsWith('0.')) {
    throw new RangeError('Alpha must be strictly between 0 and 1.');
  }
  const alternativeText = parseAlternativeDecimal(alternative);
  return {
    horizon,
    stride,
    alpha: typeof alpha === 'string' ? alphaText : alpha,
    alternative: typeof alternative === 'string' ? alternativeText : alternative,
  };
}

function binomial(n, k) {
  const cutoff = Math.min(k, n - k);
  let coefficient = 1n;
  for (let index = 1; index <= cutoff; index++) {
    coefficient = coefficient * BigInt(n - index + 1) / BigInt(index);
  }
  return coefficient;
}

export function exactPValue(n, aWins) {
  countInRange('Discordances', n, 0, MAX_HORIZON);
  countInRange('A wins', aWins, 0, n);
  const cutoff = Math.min(aWins, n - aWins);
  let coefficient = 1n;
  let tail = 1n;
  for (let k = 1; k <= cutoff; k++) {
    coefficient = coefficient * BigInt(n - k + 1) / BigInt(k);
    tail += coefficient;
  }
  return Math.min(1, Number(2n * tail) / 2 ** n);
}

function mixtureEValue(n, aWins) {
  countInRange('Discordances', n, 0, MAX_HORIZON);
  countInRange('A wins', aWins, 0, n);
  const denominator = BigInt(n + 1) * binomial(n, aWins);
  return 2 ** n / Number(denominator);
}

export function logEValue(n, aWins) {
  return Math.log(mixtureEValue(n, aWins));
}

function advanceCounts(previous) {
  const n = previous.length;
  const next = new Array(n + 1);
  next[0] = previous[0];
  for (let k = 1; k < n; k++) next[k] = previous[k - 1] + previous[k];
  next[n] = previous[n - 1];
  return next;
}

function advanceWeights(previous, win, loss) {
  const n = previous.length;
  const next = new Float64Array(n + 1);
  next[0] = previous[0] * loss;
  for (let k = 1; k < n; k++) {
    next[k] = previous[k - 1] * win + previous[k] * loss;
  }
  next[n] = previous[n - 1] * win;
  return next;
}

function rawCutoff(choose, allowance, alphaDenominator) {
  let tail = 0n;
  let cutoff = -1;
  const middle = (choose.length - 1) / 2;
  for (let k = 0; k <= middle; k++) {
    tail += choose[k];
    if (2n * tail * alphaDenominator > allowance) break;
    cutoff = k;
  }
  return cutoff;
}

function anytimeCutoff(choose, allowance, alphaDenominator) {
  const n = choose.length - 1;
  let cutoff = -1;
  for (let k = 0; k <= n / 2; k++) {
    if (BigInt(n + 1) * choose[k] * alphaDenominator > allowance) break;
    cutoff = k;
  }
  return cutoff;
}

function spendingCutoff(counts, allowance, budgetDenominator) {
  const n = counts.length - 1;
  let spent = 0n;
  let cutoff = -1;
  for (let k = 0; k <= n / 2; k++) {
    spent += k === n - k ? counts[k] : counts[k] + counts[n - k];
    if (spent * budgetDenominator > allowance) break;
    cutoff = k;
  }
  return cutoff;
}

function recordLook(state, n, cutoff, pathCount, nullCountCeiling, deterministicAlternative) {
  let firstCount = 0n;
  // Preserve the two-sided sum's order for the existing CSV values.
  let firstWeight = 0;
  let firstA = 0;
  let firstB = 0;
  for (let k = 0; k <= cutoff; k++) {
    const mirror = n - k;
    firstCount += state.counts[k];
    firstB += state.weights[k];
    firstWeight += state.weights[k];
    state.counts[k] = 0n;
    state.weights[k] = 0;
    if (k !== mirror) {
      firstCount += state.counts[mirror];
      firstA += state.weights[mirror];
      firstWeight += state.weights[mirror];
      state.counts[mirror] = 0n;
      state.weights[mirror] = 0;
    }
  }
  state.removed += firstCount;
  state.power += firstWeight;
  state.powerA += firstA;
  state.powerB += firstB;
  let nullEndpoint = 'interior';
  if (state.removed === 0n) nullEndpoint = 'zero';
  else if (state.removed === pathCount) nullEndpoint = 'one';

  // An interior decimal q gives positive probability to every path. Symmetric,
  // disjoint tails make both directions possible whenever either can cross.
  const directionalEndpoint = nullEndpoint === 'zero' ? 'zero' : 'interior';
  const altEndpoints = deterministicAlternative
    ? {
        total: state.power === 1 ? 'one' : 'zero',
        a: state.powerA === 1 ? 'one' : 'zero',
        b: state.powerB === 1 ? 'one' : 'zero',
      }
    : { total: nullEndpoint, a: directionalEndpoint, b: directionalEndpoint };
  const totalPaths = Number(pathCount);
  state.rows.push({
    n,
    lower: cutoff < 0 ? null : cutoff,
    upper: cutoff < 0 ? null : n - cutoff,
    nullFirst: Number(firstCount) / totalPaths,
    nullCumulative: Number(state.removed) / totalPaths,
    nullEndpoint,
    fitsCeiling: state.removed <= nullCountCeiling,
    altFirst: Math.min(1, firstWeight),
    altCumulative: Math.min(1, state.power),
    altFirstA: Math.min(1, firstA),
    altFirstB: Math.min(1, firstB),
    altCumulativeA: Math.min(1, state.powerA),
    altCumulativeB: Math.min(1, state.powerB),
    altEndpoints,
  });
}

export function audit(options) {
  const config = validatedConfig(options);
  const { horizon, stride, alpha, alternative } = config;
  const alternativeText = scaleDecimal(alternative);
  const { win, loss } = alternativeWeights(alternativeText);
  const deterministicAlternative = alternativeText === '0' || alternativeText === '1';
  const alphaDigits = scaleDecimal(alpha).slice(2);
  const alphaNumerator = BigInt(alphaDigits);
  const alphaDenominator = 10n ** BigInt(alphaDigits.length);
  const spendDenominator = alphaDenominator * BigInt(horizon);
  const states = Object.fromEntries(POLICY_NAMES.map(name => [
    name, { counts: [1n], weights: [1], removed: 0n, power: 0, powerA: 0, powerB: 0, rows: [] },
  ]));
  const looks = [];
  let choose = [1n];
  let pathCount = 1n;

  for (let n = 1; n <= horizon; n++) {
    pathCount *= 2n;
    choose = advanceCounts(choose);
    for (const state of Object.values(states)) {
      state.counts = advanceCounts(state.counts);
      state.weights = advanceWeights(state.weights, win, loss);
      // Each already-rejected prefix has two extensions at the next depth.
      state.removed *= 2n;
    }
    if (n % stride !== 0 && n !== horizon) continue;
    looks.push(n);

    const allowance = alphaNumerator * pathCount;
    const raw = rawCutoff(choose, allowance, alphaDenominator);
    const anytime = anytimeCutoff(choose, allowance, alphaDenominator);
    const spending = spendingCutoff(
      states.spending.counts,
      allowance * BigInt(n) - states.spending.removed * spendDenominator,
      spendDenominator,
    );
    // The rejected path count is an integer, so the floor preserves inclusive equality.
    const nullCountCeiling = allowance / alphaDenominator;
    const cutoffs = { fixed: n === horizon ? raw : -1, naive: raw, spending, anytime };
    for (const name of POLICY_NAMES) {
      recordLook(states[name], n, cutoffs[name], pathCount, nullCountCeiling, deterministicAlternative);
    }
  }

  const policies = Object.fromEntries(POLICY_NAMES.map(name => {
    const { rows } = states[name];
    const final = rows.at(-1);
    return [name, {
      rows,
      nullRisk: final.nullCumulative,
      nullEndpoint: final.nullEndpoint,
      fitsCeiling: final.fitsCeiling,
      power: final.altCumulative,
      powerA: final.altCumulativeA,
      powerB: final.altCumulativeB,
      powerEndpoints: final.altEndpoints,
    }];
  }));
  return { config, looks, policies };
}

const PAIR_HEADER_ALIASES = { a: 'v1_correct', b: 'v2_correct', case_id: 'sample_id' };
const PAIR_COLUMN_FLAGS = { a: '--a-column', b: '--b-column', case_id: '--id-column' };
const PAIR_OUTCOMES = new Map([
  ['0', 0], ['false', 0], ['no', 0], ['fail', 0], ['failed', 0],
  ['1', 1], ['true', 1], ['yes', 1], ['pass', 1], ['passed', 1],
]);
const PAIR_DELIMITERS = new Map([['comma', ','], ['semicolon', ';'], ['tab', '\t']]);

function outcomeKey(label) {
  return label.trim().normalize('NFC').toLowerCase();
}

function pairOutcomeEncoding({ success, failure } = {}) {
  if (success === undefined && failure === undefined) {
    return { scores: PAIR_OUTCOMES, expected: '0 or 1, true/false, yes/no, pass/fail, or passed/failed' };
  }
  const successKey = outcomeKey(success ?? '');
  const failureKey = outcomeKey(failure ?? '');
  if (!successKey || !failureKey) {
    throw new SyntaxError('Provide both --success-value and --failure-value with nonblank labels.');
  }
  if (successKey === failureKey) {
    throw new SyntaxError('--success-value and --failure-value must be different after trimming, Unicode normalization, and case conversion.');
  }
  return {
    scores: new Map([[successKey, 1], [failureKey, 0]]),
    expected: `${JSON.stringify(success.trim())} for success or ${JSON.stringify(failure.trim())} for failure`,
  };
}

function pairFieldLocation(lineNumber, column, name) {
  return `Line ${lineNumber}, column ${column + 1}${name ? ` (${name})` : ''}`;
}

function csvRecordPattern(separator) {
  const padding = String.raw`[^\S\r\n${separator}]*`;
  return new RegExp(String.raw`(?:${padding}"((?:[^"]|"")*)"${padding}|([^"${separator}\r\n]*))(${separator}|\r\n|\r|\n|$)`, 'y');
}

function readCsvRecord(text, offset, line, malformedField, pattern, separator) {
  pattern.lastIndex = offset;
  const lineBreak = /\r\n|\r|\n/g;
  const fields = [];
  const fieldLines = [];
  while (true) {
    const match = pattern.exec(text);
    if (!match) throw malformedField(fields.length, line);
    const [, quoted, plain, delimiter] = match;
    fields.push(quoted?.replaceAll('""', '"') ?? plain);
    fieldLines.push(line);
    if (quoted) {
      while (lineBreak.test(quoted)) line++;
    }
    if (delimiter !== separator) return { fields, fieldLines, lastLine: line, nextOffset: pattern.lastIndex };
  }
}

export function readCsvFields(line, malformedField) {
  return readCsvRecord(line, 0, 1, malformedField, csvRecordPattern(','), ',').fields;
}

export function decodeCsvBytes(bytes, { ignoreBOM = false } = {}) {
  try {
    return new TextDecoder('utf-8', { fatal: true, ignoreBOM }).decode(bytes);
  } catch (error) {
    // Find the longest prefix that decodes without flushing an incomplete character.
    let prefix = '';
    let low = 0;
    let high = bytes.length;
    while (low < high) {
      const length = Math.ceil((low + high) / 2);
      try {
        prefix = new TextDecoder('utf-8', { fatal: true })
          .decode(bytes.subarray(0, length), { stream: true });
        low = length;
      } catch {
        high = length - 1;
      }
    }
    const lines = prefix.split(/\r\n|\r|\n/);
    let column = 1;
    for (const character of lines.at(-1)) column++;
    throw new SyntaxError(`Line ${lines.length}, character column ${column}: invalid UTF-8. Open the original file and save it as UTF-8 CSV.`, { cause: error });
  }
}

export class DuplicateCaseIdError extends SyntaxError {}

function* readPairRecords(text, malformedField, separator) {
  const pattern = csvRecordPattern(separator);
  let offset = 0;
  let line = 1;
  while (offset < text.length) {
    const record = readCsvRecord(text, offset, line, malformedField, pattern, separator);
    if (record.fields.length > 1 || text.slice(offset, record.nextOffset).trim()) yield record;
    offset = record.nextOffset;
    line = record.lastLine + 1;
  }
}

function findPairColumn(role, requested, { fields: headers, fieldLines }, trimmed, normalized) {
  const flag = PAIR_COLUMN_FLAGS[role];
  const explicit = requested !== undefined;
  const name = requested ?? role;
  const location = pairFieldLocation(fieldLines[0], 0);
  if (!name.trim()) {
    throw new SyntaxError(`${location}: ${flag} requires a nonblank header name. Use the name of an existing header.`);
  }
  let candidates = headers;
  let key = name;
  if (!headers.includes(name)) {
    if (explicit) {
      candidates = trimmed;
      key = name.trim();
    } else {
      candidates = normalized;
      key = normalized.includes(role) ? role : PAIR_HEADER_ALIASES[role];
    }
  }
  const index = candidates.indexOf(key);
  if (index === -1) {
    if (explicit) {
      throw new SyntaxError(`${location}: cannot find ${flag} header ${JSON.stringify(name)}. Use the name of an existing header or rename the intended column to match.`);
    }
    return index;
  }
  const duplicate = candidates.indexOf(key, index + 1);
  if (duplicate !== -1) {
    const first = JSON.stringify(headers[index]);
    const second = JSON.stringify(headers[duplicate]);
    const repair = first === second ? `Give one ${first} column a unique header.`
      : `Rename the intended column to "${role}" or select its exact header with ${flag}.`;
    throw new SyntaxError(`${pairFieldLocation(fieldLines[duplicate], duplicate)}: ambiguous ${role} headers ${first} and ${second}. ${repair}`);
  }
  return index;
}

export function formatPairColumns({ a, b, case_id: caseId, reference }) {
  const outcomes = `A = ${JSON.stringify(a)}, B = ${JSON.stringify(b)}`;
  const columns = caseId === undefined ? outcomes : `${outcomes}, case ID = ${JSON.stringify(caseId)}`;
  return reference === undefined ? columns : `${columns}, reference = ${JSON.stringify(reference)}`;
}

function findExactPairHeader(name, flag, { fields, fieldLines }) {
  if (name === undefined) return -1;
  const location = pairFieldLocation(fieldLines[0], 0);
  if (!name.trim()) throw new SyntaxError(`${location}: ${flag} requires a nonblank header name.`);
  const index = fields.indexOf(name);
  if (index === -1) {
    throw new SyntaxError(`${location}: cannot find exact ${flag} header ${JSON.stringify(name)}.`);
  }
  const duplicate = fields.indexOf(name, index + 1);
  if (duplicate !== -1) {
    throw new SyntaxError(`${pairFieldLocation(fieldLines[duplicate], duplicate)}: duplicate ${flag} header ${JSON.stringify(name)}.`);
  }
  return index;
}

export function readPairsCsv(text, {
  allowDuplicateCaseIds = false, columns = {}, groupBy, contextColumn, referenceColumn,
  delimiter = 'comma', outcomeValues,
} = {}) {
  if (typeof text !== 'string') throw new TypeError('CSV content must be text.');
  const separator = PAIR_DELIMITERS.get(delimiter);
  if (separator === undefined) {
    throw new RangeError('Use --delimiter comma, --delimiter semicolon, or --delimiter tab for paired CSV input.');
  }
  const useReference = referenceColumn !== undefined;
  if (useReference && (outcomeValues?.success !== undefined || outcomeValues?.failure !== undefined)) {
    throw new SyntaxError('Use --reference-column without --success-value or --failure-value.');
  }
  const encoding = useReference ? null : pairOutcomeEncoding(outcomeValues);
  let trimmed;
  const records = readPairRecords(text.replace(/^\uFEFF/, ''), (column, line) => new SyntaxError(
    `${pairFieldLocation(line, column, trimmed?.[column])}: malformed quoted field. Separate fields with ${delimiter}s, enclose fields containing ${delimiter}s or line breaks in double quotes, and double any quotes inside them.`
  ), separator);
  const { value: header } = records.next();
  if (!header) throw new SyntaxError(`Line 1, column 1: missing CSV header a${separator}b.`);
  const { fields: headers, fieldLines: headerLines } = header;
  trimmed = headers.map(field => field.trim());
  const normalized = trimmed.map(name => name.toLowerCase().replace(/\s+/g, '_'));
  const positions = Object.entries(PAIR_COLUMN_FLAGS).map(([role, flag]) =>
    ({ role, flag, index: findPairColumn(role, columns[role], header, trimmed, normalized) }));
  const missing = positions.filter(({ role, index }) => role !== 'case_id' && index === -1);
  if (missing.length) {
    const names = missing.map(({ role }) => role).join(' and ');
    const flags = missing.map(({ flag }) => flag).join(' and ');
    const label = missing.length === 1 ? 'header' : 'headers';
    const location = pairFieldLocation(headerLines[0], 0);
    throw new SyntaxError(`${location}: missing required ${label} ${names}. Re-export as UTF-8 CSV with ${delimiter}s between fields if needed. Use "a${separator}b" as the outcome headers or select them with ${flags}. Use "case_id${separator}a${separator}b" or --id-column to include case IDs.`);
  }
  const selected = positions.filter(({ index }) => index !== -1);
  for (const [position, { index, flag }] of selected.entries()) {
    const shared = selected.find((other, i) => i > position && other.index === index);
    if (shared) {
      const location = pairFieldLocation(headerLines[index], index, trimmed[index]);
      throw new SyntaxError(`${location}: A, B, and case ID must use distinct columns. Use ${flag} or ${shared.flag} to select a different header.`);
    }
  }

  const referenceIndex = findExactPairHeader(referenceColumn, '--reference-column', header);
  if (useReference && selected.some(({ index }) => index === referenceIndex)) {
    const location = pairFieldLocation(headerLines[referenceIndex], referenceIndex, referenceColumn);
    throw new SyntaxError(`${location}: Choose a reference column distinct from A, B, and case ID.`);
  }
  const groupColumn = findExactPairHeader(groupBy, '--group-csv', header);
  const contextIndex = findExactPairHeader(contextColumn, '--context-column', header);
  const groups = groupColumn === -1 ? undefined : [];
  const context = contextIndex === -1 ? undefined : [];
  const pairs = [];
  const [aColumn, bColumn, idColumn] = positions.map(({ index }) => index);
  const outcomeColumns = [aColumn, bColumn];
  const firstLineByCaseId = idColumn !== -1 && !allowDuplicateCaseIds ? new Map() : null;
  for (const { fields: values, fieldLines, lastLine } of records) {
    if (pairs.length === MAX_PAIRS) {
      throw new RangeError(`${pairFieldLocation(fieldLines[0], 0)}: Use at most ${MAX_PAIRS} pairs.`);
    }
    if (values.length < headers.length) {
      const location = pairFieldLocation(lastLine, values.length, trimmed[values.length]);
      throw new SyntaxError(`${location}: missing field. Match the number of fields in the header and include a ${delimiter} for an empty field.`);
    }
    if (values.length > headers.length) {
      const location = pairFieldLocation(fieldLines[headers.length], headers.length);
      throw new SyntaxError(`${location}: extra field. Match the number of fields in the header. Quote values containing ${delimiter}s or remove surplus fields.`);
    }
    const reference = values[referenceIndex];
    if (useReference && !reference.trim()) {
      const location = pairFieldLocation(fieldLines[referenceIndex], referenceIndex, referenceColumn);
      throw new SyntaxError(`${location}: missing reference value. Enter the reviewed value.`);
    }
    const pair = outcomeColumns.map(column => {
      const outcome = values[column];
      if (useReference) {
        if (!outcome.trim()) {
          const location = pairFieldLocation(fieldLines[column], column, trimmed[column]);
          throw new SyntaxError(`${location}: missing outcome value. Enter the recorded value.`);
        }
        return Number(outcome === reference);
      }
      const value = encoding.scores.get(outcomeKey(outcome));
      if (value === undefined) {
        throw new SyntaxError(`${pairFieldLocation(fieldLines[column], column, trimmed[column])}: expected ${encoding.expected}. Check the original outcome.`);
      }
      return value;
    });
    if (idColumn !== -1) {
      const caseId = values[idColumn];
      const line = fieldLines[idColumn];
      const location = pairFieldLocation(line, idColumn, trimmed[idColumn]);
      if (!caseId.trim()) {
        throw new SyntaxError(`${location}: missing case ID. Enter the original case ID.`);
      }
      const firstLine = firstLineByCaseId?.get(caseId);
      if (firstLine !== undefined) {
        throw new DuplicateCaseIdError(`${location}: duplicate case ID ${JSON.stringify(caseId)} (first seen on line ${firstLine}). Remove duplicate rows or give distinct cases unique IDs.`);
      }
      firstLineByCaseId?.set(caseId, line);
      pair.push(caseId);
    }
    if (groups) {
      const group = values[groupColumn];
      if (!group.trim()) {
        throw new SyntaxError(`${pairFieldLocation(fieldLines[groupColumn], groupColumn, groupBy)}: missing group value.`);
      }
      groups.push(group);
    }
    if (context) context.push(values[contextIndex]);
    pairs.push(pair);
  }
  if (!pairs.length) throw new SyntaxError(`Line ${header.lastLine + 1}, column 1: add at least one pair of outcomes after the header.`);
  const inputColumns = selected.map(({ role, index }) => {
    const name = trimmed[index];
    return [role, trimmed.indexOf(name) === trimmed.lastIndexOf(name) ? name : headers[index]];
  });
  const input = { pairs, columns: Object.fromEntries(inputColumns) };
  if (useReference) input.columns.reference = referenceColumn;
  if (groups) input.groups = groups;
  if (context) input.context = context;
  return input;
}

export function parsePairsCsv(text, options) {
  return readPairsCsv(text, options).pairs;
}

export function demoPairs() {
  const signs = [
    ...Array(6).fill(1), ...Array(6).fill(0),
    ...Array.from({ length: 44 }, (_, i) => i % 3 === 0 ? [1, 0] : [0, 1]).flat(),
  ];
  return signs.flatMap((sign, i) => {
    const pair = [sign, 1 - sign];
    if (i % 5 !== 0) return [pair];
    const tie = i % 2;
    return [[tie, tie], pair];
  });
}

export function replay(pairs, result) {
  if (!Array.isArray(pairs) || pairs.length > MAX_PAIRS) {
    throw new RangeError(`Provide an array of up to ${MAX_PAIRS} pairs.`);
  }
  const { looks, policies, config } = result;
  const firstCrossings = Object.fromEntries(POLICY_NAMES.map(name => [name, null]));
  const rows = [];
  let aWins = 0;
  let jointSuccesses = 0;
  let discordant = 0;
  let monitoredAWins = 0;
  let hasCaseIds = false;

  for (const [index, pair] of pairs.entries()) {
    if (!Array.isArray(pair) || (pair.length !== 2 && pair.length !== 3)
      || (pair[0] !== 0 && pair[0] !== 1) || (pair[1] !== 0 && pair[1] !== 1)) {
      throw new TypeError(`Pair ${index + 1} must contain exactly two binary numbers.`);
    }
    const [a, b, caseId] = pair;
    if (pair.length === 3) {
      if (typeof caseId !== 'string' || !caseId.trim()) {
        throw new TypeError(`Pair ${index + 1} must have a nonblank case ID.`);
      }
      hasCaseIds = true;
    }
    if (a === b) {
      jointSuccesses += a;
      continue;
    }
    discordant++;
    aWins += a;
    if (discordant <= config.horizon) monitoredAWins += a;
    const lookIndex = rows.length;
    if (discordant !== looks[lookIndex]) continue;

    const point = { n: discordant, pairIndex: index + 1, aWins };
    if (caseId !== undefined) point.caseId = caseId;
    const eValue = mixtureEValue(discordant, aWins);
    rows.push({
      ...point,
      pValue: exactPValue(discordant, aWins),
      eValue,
      logEValue: Math.log(eValue),
    });
    for (const name of POLICY_NAMES) {
      const boundary = policies[name].rows[lookIndex];
      if (firstCrossings[name] === null && boundary.lower !== null
        && (aWins <= boundary.lower || aWins >= boundary.upper)) {
        firstCrossings[name] = point;
      }
    }
  }
  const monitored = Math.min(discordant, config.horizon);
  return {
    pairCount: pairs.length,
    concordant: pairs.length - discordant,
    jointSuccesses,
    discordant,
    aWins,
    bWins: discordant - aWins,
    monitored,
    monitoredAWins,
    monitoredBWins: monitored - monitoredAWins,
    firstCrossings,
    rows,
    ...(hasCaseIds ? { hasCaseIds } : {}),
  };
}

export function noCrossingStatus(policy, observedLooks, reachedHorizon) {
  if (policy === 'fixed' && !reachedHorizon) return 'Final look not reached';
  if (observedLooks === 0) return 'No scheduled looks observed';
  if (!reachedHorizon) return 'No rejection yet';
  return 'No rejection at observed looks';
}

function csvSettings({ horizon, stride, alpha, alternative }) {
  return [horizon, stride, scaleDecimal(alpha), scaleDecimal(alternative)];
}

function csvField(value) {
  const text = String(value ?? '');
  return /[",\r\n]|^\s|\s$/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
}

export function spreadsheetCsv(rows) {
  return '\uFEFF' + rows.map(row => row.map(csvField).join(',')).join('\r\n') + '\r\n';
}

export function auditCsv({ config, policies }) {
  const header = [
    'horizon,stride,alpha,alternative,policy,discordances,lower_a_wins,upper_a_wins',
    'null_first,null_cumulative,alt_first,alt_cumulative',
    'alt_first_a,alt_first_b,alt_cumulative_a,alt_cumulative_b',
    'null_endpoint,alt_endpoint,alt_endpoint_a,alt_endpoint_b,fits_ceiling',
  ].join(',');
  const lines = [header];
  const settings = csvSettings(config);
  for (const name of POLICY_NAMES) {
    for (const row of policies[name].rows) {
      lines.push([
        ...settings, name, row.n, row.lower, row.upper,
        row.nullFirst, row.nullCumulative, row.altFirst, row.altCumulative,
        row.altFirstA, row.altFirstB, row.altCumulativeA, row.altCumulativeB,
        row.nullEndpoint, row.altEndpoints.total, row.altEndpoints.a, row.altEndpoints.b,
        row.fitsCeiling,
      ].join(','));
    }
  }
  return lines.join('\n') + '\n';
}

export function replayCsv({ config, policies }, observed) {
  const lines = [
    'horizon,stride,alpha,alternative,policy,discordances,look_reached,data_pair_index,a_wins,fixed_look_p_value,e_value,lower_a_wins,upper_a_wins,first_crossing'
      + (observed.hasCaseIds ? ',case_id' : ''),
  ];
  const settings = csvSettings(config);
  for (const name of POLICY_NAMES) {
    const first = observed.firstCrossings[name];
    for (const [index, boundary] of policies[name].rows.entries()) {
      const look = observed.rows[index];
      const fields = [
        ...settings, name, boundary.n, look !== undefined, look?.pairIndex, look?.aWins, look?.pValue,
        look?.eValue,
        boundary.lower, boundary.upper, look ? first?.n === boundary.n : null,
      ];
      if (observed.hasCaseIds) fields.push(csvField(look?.caseId));
      lines.push(fields.join(','));
    }
  }
  return lines.join('\n') + '\n';
}
