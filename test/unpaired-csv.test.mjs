import assert from 'node:assert/strict';
import test from 'node:test';
import { parseTrafficCsv } from '../scripts/unpaired-csv.mjs';

test('parses spreadsheet CSV exports with reordered and extra columns', () => {
  const csv = '\uFEFF\r\nDate, B_TOTAL ," A_ToTaL "\r\n\r\n'
    + '"Monday, phase ""A""",800,"1,200"\r\n  \r\nTuesday,"1,300",1200\r\n';
  assert.deepEqual(parseTrafficCsv(csv), [
    { aTotal: 1200, bTotal: 800 },
    { aTotal: 1200, bTotal: 1300 },
  ]);
});

test('locates missing and duplicated required headers', () => {
  assert.throws(() => parseTrafficCsv('\nDate,A_TOTAL\nMonday,100\n'),
    /line 2, column 3.*missing.*b_total/i);
  assert.throws(() => parseTrafficCsv('A_TOTAL,B_TOTAL,a_total\n100,100,100\n'),
    /line 1, column 3.*duplicate.*a_total/i);
});

test('locates missing and extra fields in data rows', () => {
  assert.throws(() => parseTrafficCsv('a_total,b_total\n\n100\n'),
    /line 3, column 2.*b_total.*missing/i);
  assert.throws(() => parseTrafficCsv('a_total,b_total\n1,000,100\n'),
    /line 2, column 3.*extra/i);
});

test('locates unsupported multiline fields and malformed quotes', () => {
  assert.throws(() => parseTrafficCsv('a_total,b_total,notes\n1200,1000,"new\nusers"\n'),
    /line 2, column 3.*quoted/i);
  assert.throws(() => parseTrafficCsv('a_total,b_total\n"1200"oops,1000\n'),
    /line 2, column 1.*quoted/i);
});

test('locates invalid cumulative counts', () => {
  for (const field of ['-5', '1.5', '1e3', '1000001', '"12,34"']) {
    assert.throws(() => parseTrafficCsv(`a_total,b_total\n100,${field}\n`),
      /line 2, column 2.*b_total.*whole number/i, field);
  }
  assert.deepEqual(parseTrafficCsv('a_total,b_total\n"1,000,000",1\n'), [{ aTotal: 1000000, bTotal: 1 }]);
});

test('explains how to fill blank cumulative counts at the first and later looks', () => {
  assert.throws(() => parseTrafficCsv('a_total,b_total\n,100\n'),
    /line 2, column 1.*a_total.*missing count.*positive cumulative count/i);
  const csv = '\uFEFFDay, B_TOTAL ," A_ToTaL ",Notes\r\n'
    + 'Monday,"8,200","9,100","weekend"\r\n\r\n'
    + 'Tuesday,,"14,500","no new traffic in B"\r\n';
  assert.throws(() => parseTrafficCsv(csv),
    /line 4, column 2.*b_total.*missing count.*repeat the previous count/i);
  assert.deepEqual(parseTrafficCsv(csv.replace('Tuesday,,', 'Tuesday,"8,200",')), [
    { aTotal: 9100, bTotal: 8200 },
    { aTotal: 14500, bTotal: 8200 },
  ]);
});

test('requires traffic in both arms at the first look', () => {
  assert.throws(() => parseTrafficCsv('a_total,b_total\n12,0\n'),
    /line 2, column 2.*b_total.*positive/i);
});

test('requires cumulative traffic to advance with no decreases', () => {
  assert.throws(() => parseTrafficCsv('a_total,b_total\n12,10\n11,13\n'),
    /line 3, column 1.*a_total.*decreas/i);
  assert.throws(() => parseTrafficCsv('a_total,b_total\n12,10\n12,10\n'),
    /line 3, column 1.*a_total.*b_total.*increase/i);
});

test('locates missing input and excessive schedules', () => {
  assert.throws(() => parseTrafficCsv('\uFEFF\n'), /line 1, column 1.*header/i);
  assert.throws(() => parseTrafficCsv('a_total,b_total\n\n'), /line 2, column 1.*look/i);
  const rows = Array.from({ length: 101 }, (_, index) => `${index + 1},1`);
  assert.throws(() => parseTrafficCsv(['a_total,b_total', ...rows].join('\n')),
    /line 102, column 1.*100.*looks/i);
});
