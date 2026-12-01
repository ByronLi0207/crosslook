import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { audit, exactPValue, logEValue } from '../docs/engine.mjs';

const fixtureUrl = new URL('./fixtures/r-reference.csv', import.meta.url);
const [header, ...lines] = readFileSync(fixtureUrl, 'utf8').trim().split(/\r?\n/);
const columns = header.split(',');
const reference = lines.map((line) => Object.fromEntries(
  line.split(',').map((value, i) => {
    const column = columns[i];
    if (column === 'kind' || column === 'policy') return [column, value];
    return [column, value === '' ? null : Number(value)];
  }),
));

function closeTo(actual, expected, tolerance, label) {
  assert.ok(Number.isFinite(actual), `${label} must be finite`);
  assert.ok(Math.abs(actual - expected) <= tolerance, `${label}: ${actual} versus ${expected}`);
}

test('point evidence agrees with base R binom.test and lbeta, including small tails', () => {
  for (const { n, aWins, pValue, logE } of reference.filter(({ kind }) => kind === 'point')) {
    closeTo(exactPValue(n, aWins), pValue, pValue * 4e-12, `p at ${aWins}/${n}`);
    closeTo(logEValue(n, aWins), logE, 4e-12, `log e at ${aWins}/${n}`);
  }
});

test('reproduces the published exact conditional McNemar example', () => {
  // Fagerland, Lydersen and Laake (2013), Tables 1 and 6, DOI 10.1186/1471-2288-13-91.
  // The discordant counts are 1 and 7; the paper reports the p-value as 0.0703.
  assert.equal(exactPValue(8, 1).toFixed(4), '0.0703');
  assert.equal(exactPValue(8, 7).toFixed(4), '0.0703');
});

test('mirrored decimal alternatives preserve tiny first crossings at look nine', () => {
  // The rare sign must fall in the first six positions to survive earlier looks.
  // At look nine, one rare sign then reaches the symmetric cutoff.
  const tail = 1e-18;
  const common = Number('0.999999999999999999');
  const expected = 6 * (tail * common ** 8 + tail ** 8 * common);
  for (const [alternative, canonical] of [
    [tail, tail],
    ['1e-18', '0.000000000000000001'],
    ['0.999999999999999999', '0.999999999999999999'],
  ]) {
    const result = audit({ horizon: 9, alternative });
    assert.equal(result.config.alternative, canonical);
    const final = result.policies.naive.rows.at(-1);
    assert.equal(final.n, 9);
    closeTo(final.altFirst, expected, expected * 4e-15, `q=${alternative}`);
  }
});

const scenarios = new Map();
for (const row of reference.filter(({ kind }) => kind === 'audit')) {
  const key = [row.horizon, row.stride, row.alpha, row.alternative].join(',');
  if (!scenarios.has(key)) scenarios.set(key, []);
  scenarios.get(key).push(row);
}

const policyNames = ['fixed', 'naive', 'spending', 'anytime'];
const massFields = ['nullFirst', 'nullCumulative', 'altFirst', 'altCumulative'];
for (const rows of scenarios.values()) {
  const { horizon, stride, alpha, alternative } = rows[0];
  test(`R audit agrees for H=${horizon}, stride=${stride}, alpha=${alpha}, q=${alternative}`, () => {
    const { looks, policies } = audit({ horizon, stride, alpha, alternative });
    assert.deepEqual(looks, rows.filter(({ policy }) => policy === 'fixed').map(({ n }) => n));

    for (const name of policyNames) {
      const expected = rows.filter(({ policy }) => policy === name);
      const actual = policies[name];
      assert.equal(actual.rows.length, expected.length, `${name} row count`);
      for (const [i, row] of expected.entries()) {
        const observed = actual.rows[i];
        const label = `${name}, n=${row.n}`;
        assert.equal(observed.n, row.n, `${label}: look`);
        assert.equal(observed.lower, row.lower, `${label}: lower boundary`);
        assert.equal(observed.upper, row.upper, `${label}: upper boundary`);
        for (const field of massFields) {
          closeTo(observed[field], row[field], 2e-12, `${label}: ${field}`);
        }
      }
      closeTo(actual.nullRisk, expected.at(-1).nullCumulative, 2e-12, `${name}: null risk`);
      closeTo(actual.power, expected.at(-1).altCumulative, 2e-12, `${name}: power`);
    }
  });
}
