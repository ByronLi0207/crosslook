const MAX_TOTAL = 1_000_000;
const MAX_LOOKS = 100;

function readRow(line, lineNumber) {
  // Each match consumes one field and its delimiter. Newlines in quotes are unsupported.
  const fieldPattern = /(?:[ \t]*"((?:[^"]|"")*)"[ \t]*|([^",]*))(,|$)/y;
  const fields = [];
  while (true) {
    const match = fieldPattern.exec(line);
    if (!match) {
      throw new SyntaxError(
        `Line ${lineNumber}, column ${fields.length + 1}: malformed quoted field. Fields must stay on one line.`
      );
    }
    fields.push((match[1]?.replaceAll('""', '"') ?? match[2]).trim());
    if (!match[3]) return fields;
  }
}

function requiredColumn(headers, name, lineNumber) {
  const index = headers.indexOf(name);
  if (index === -1) {
    throw new SyntaxError(`Line ${lineNumber}, column ${headers.length + 1}: missing required header ${name}.`);
  }
  const duplicate = headers.indexOf(name, index + 1);
  if (duplicate !== -1) {
    throw new SyntaxError(`Line ${lineNumber}, column ${duplicate + 1}: duplicate required header ${name}.`);
  }
  return index;
}

function readTotal(field, previous, location) {
  if (field === '') {
    const instruction = previous === undefined
      ? 'Enter the positive cumulative count at the first look.'
      : 'Enter the cumulative count. Repeat the previous count if this arm added no observations.';
    throw new RangeError(`${location}: missing count. ${instruction}`);
  }
  const total = Number(field.replaceAll(',', ''));
  if (!/^(?:\d+|\d{1,3}(?:,\d{3})+)$/.test(field) || total > MAX_TOTAL) {
    throw new RangeError(`${location}: expected a whole number from 0 to ${MAX_TOTAL}. Quote counts with thousands separators.`);
  }
  if (previous === undefined && total === 0) {
    throw new RangeError(`${location}: the first look requires a positive count in both arms.`);
  }
  if (previous !== undefined && total < previous) {
    throw new RangeError(`${location}: cumulative counts cannot decrease.`);
  }
  return total;
}

export function parseTrafficCsv(text) {
  const lines = text.replace(/^\uFEFF/, '').split(/\r\n|\r|\n/);
  const headerIndex = lines.findIndex(line => line.trim());
  if (headerIndex === -1) throw new SyntaxError('Line 1, column 1: missing CSV header a_total,b_total.');

  const headerLine = headerIndex + 1;
  const headers = readRow(lines[headerIndex], headerLine).map(field => field.toLowerCase());
  const aColumn = requiredColumn(headers, 'a_total', headerLine);
  const bColumn = requiredColumn(headers, 'b_total', headerLine);
  const looks = [];
  for (let index = headerLine; index < lines.length; index++) {
    if (!lines[index].trim()) continue;
    const lineNumber = index + 1;
    const location = (column, name) => `Line ${lineNumber}, column ${column + 1}${name ? ` (${name})` : ''}`;
    if (looks.length === MAX_LOOKS) {
      throw new RangeError(`${location(0)}: expected at most ${MAX_LOOKS} looks.`);
    }
    const fields = readRow(lines[index], lineNumber);
    if (fields.length < headers.length) {
      throw new SyntaxError(`${location(fields.length, headers[fields.length])}: missing field.`);
    }
    if (fields.length > headers.length) {
      throw new SyntaxError(`${location(headers.length)}: extra field. Quote counts with thousands separators.`);
    }
    const previous = looks.at(-1);
    const aTotal = readTotal(fields[aColumn], previous?.aTotal, location(aColumn, 'a_total'));
    const bTotal = readTotal(fields[bColumn], previous?.bTotal, location(bColumn, 'b_total'));
    if (previous && aTotal === previous.aTotal && bTotal === previous.bTotal) {
      throw new RangeError(`${location(aColumn, 'a_total')}: a_total or b_total must increase at each look.`);
    }
    looks.push({ aTotal, bTotal });
  }
  if (!looks.length) throw new SyntaxError(`Line ${headerLine + 1}, column 1: expected at least one look.`);
  return looks;
}
