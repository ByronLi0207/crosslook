import assert from 'node:assert/strict';
import test from 'node:test';
import {
  audit, auditCsv, DEFAULT_CONFIG, demoPairs, exactPValue, logEValue,
  MAX_PAIRS, parsePairsCsv, replay,
} from '../docs/engine.mjs';

const close = (actual, expected, tolerance = 1e-12) => {
  assert.ok(Math.abs(actual - expected) <= tolerance, `${actual} != ${expected}`);
};

test('short paths enumerate raw rejection without double counting', () => {
  const horizon = 13;
  const alternative = 0.67;
  const alpha = 0.2;
  const result = audit({ horizon, stride: 2, alpha, alternative });
  assert.deepEqual(result.looks, [2, 4, 6, 8, 10, 12, 13]);
  const totals = result.looks.map(() => [0, 0]);
  const tails = [1];
  for (let n = 1; n <= horizon; n++) {
    const previous = tails[n - 1];
    tails[n] = Array.from({ length: n + 1 }, (_, k) =>
      n === 1 ? 1 : (previous[k] || 0) + (previous[k - 1] || 0));
  }
  for (let mask = 0; mask < 2 ** horizon; mask++) {
    const signs = Array.from({ length: horizon }, (_, i) => (mask >> i) & 1);
    let k = 0;
    const first = signs.findIndex((sign, index) => {
      k += sign;
      const n = index + 1;
      if (!result.looks.includes(n)) return false;
      const cutoff = Math.min(k, n - k);
      const count = tails[n].slice(0, cutoff + 1).reduce((a, b) => a + b, 0);
      return 2 * count / 2 ** n <= alpha;
    });
    if (first < 0) continue;
    const totalWins = signs.reduce((a, b) => a + b, 0);
    const point = totals[result.looks.indexOf(first + 1)];
    point[0] += 0.5 ** horizon;
    point[1] += alternative ** totalWins * (1 - alternative) ** (horizon - totalWins);
  }
  totals.forEach(([underNull, underAlt], i) => {
    close(result.policies.naive.rows[i].nullFirst, underNull);
    close(result.policies.naive.rows[i].altFirst, underAlt);
  });
});

test('decision thresholds include exact equality for the exact test and e-process', () => {
  assert.equal(exactPValue(5, 5), 0.0625);
  const testTie = audit({ horizon: 5, stride: 9, alpha: 0.0625, alternative: 0.5 });
  assert.equal(testTie.policies.fixed.nullRisk, 0.0625);
  assert.equal(audit({ ...testTie.config, alpha: 0.06249999999999999 }).policies.fixed.nullRisk, 0);
  const eTie = audit({ ...testTie.config, alpha: 0.1875 });
  assert.equal(eTie.policies.anytime.nullRisk, 0.0625);
  assert.equal(audit({ ...eTie.config, alpha: 0.18749999999999997 }).policies.anytime.nullRisk, 0);
  close(logEValue(5, 5), Math.log(32 / 6));
  assert.equal(logEValue(0, 0), 0);
});

test('spending and anytime stay within the relevant bounds through each look', () => {
  for (const horizon of [1, 13, 99, 191]) {
    for (const stride of [1, 7, 200]) {
      const alpha = 0.05;
      const { policies, looks } = audit({ horizon, stride, alpha, alternative: 0.7 });
      looks.forEach((n, i) => {
        assert.ok(policies.spending.rows[i].nullCumulative <= alpha * n / horizon + 1e-15);
        assert.ok(policies.anytime.rows[i].nullCumulative <= alpha + 1e-15);
        assert.ok(policies.naive.rows[i].altFirst >= 0);
      });
      assert.ok(policies.naive.nullRisk >= policies.fixed.nullRisk);
    }
  }
});

test('single endpoint policies agree where expected and power is symmetric', () => {
  const config = { horizon: 32, stride: 400, alpha: 0.05, alternative: 0.8 };
  const { policies } = audit(config);
  assert.equal(policies.fixed.nullRisk, policies.naive.nullRisk);
  assert.equal(policies.spending.nullRisk, policies.fixed.nullRisk);
  const mirror = audit({ ...config, alternative: 0.2 });
  for (const [name, policy] of Object.entries(policies)) {
    close(policy.power, mirror.policies[name].power);
  }
});

test('extreme alternative and maximum horizon keep nonnegative finite results', () => {
  const config = { horizon: 1000, stride: 3, alpha: 0.05, alternative: 1 };
  const result = audit(config);
  assert.equal(result.looks.at(-1), 1000);
  for (const policy of Object.values(result.policies)) {
    assert.ok(policy.nullRisk >= 0 && policy.nullRisk <= 1);
    assert.equal(policy.power, 1);
    assert.equal(policy.rows.reduce((sum, row) => sum + row.altFirst, 0), 1);
  }
  assert.equal(exactPValue(1000, 1000), 2 ** -999);
  assert.ok(Number.isFinite(logEValue(1000, 500)));
});

test('configuration and counts reject invalid values', () => {
  for (const patch of [
    { horizon: 0 }, { horizon: 1001 }, { horizon: 2.5 }, { stride: -1 },
    { alpha: 1 }, { alpha: 0 }, { alpha: NaN }, { alternative: 1.1 },
    { alternative: '0.6' },
  ]) assert.throws(() => audit({ ...DEFAULT_CONFIG, ...patch }), RangeError);
  assert.throws(() => exactPValue(4, 5), RangeError);
  assert.throws(() => logEValue(3, -1), RangeError);
});

test('bounded CSV parser preserves order and explains malformed input', () => {
  assert.deepEqual(parsePairsCsv('\uFEFF"a", "b"\r\n1,0\r\n\r\n"0","1"\r\n1,1\r\n'), [
    [1, 0], [0, 1], [1, 1],
  ]);
  assert.throws(() => parsePairsCsv('a,b\n'), /at least one/i);
  assert.throws(() => parsePairsCsv('b,a\n1,0'), /header/i);
  assert.throws(() => parsePairsCsv('a,b\n1,0\n1,yes'), /line 3/i);
  assert.throws(() => parsePairsCsv('a,b\n' + '1,0\n'.repeat(MAX_PAIRS + 1)), /100000|100,000/);
});

test('replay uses scheduled discordances, maps to pair rows and respects the horizon', () => {
  const result = audit({ horizon: 6, stride: 5, alpha: 0.1, alternative: 0.6 });
  const partial = replay([[1, 1], ...Array.from({ length: 5 }, () => [1, 0])], result);
  assert.equal(partial.monitored, 5);
  assert.equal(partial.pairCount, 6);
  assert.equal(partial.concordant, 1);
  assert.equal(partial.firstCrossings.fixed, null);
  assert.deepEqual(partial.firstCrossings.naive, { n: 5, pairIndex: 6, aWins: 5 });
  const full = replay([[0, 0], ...Array.from({ length: 8 }, () => [1, 0]), [0, 1]], result);
  assert.equal(full.discordant, 9);
  assert.equal(full.aWins, 8);
  assert.equal(full.bWins, 1);
  assert.equal(full.monitored, 6);
  assert.equal(full.monitoredAWins, 6);
  assert.equal(full.monitoredBWins, 0);
  assert.equal(partial.monitoredAWins, 5);
  assert.equal(partial.monitoredBWins, 0);
  assert.deepEqual(full.rows.map(row => [row.n, row.pairIndex]), [[5, 6], [6, 7]]);
  assert.deepEqual(full.firstCrossings.fixed, { n: 6, pairIndex: 7, aWins: 6 });
  assert.deepEqual(replay([[0, 0], [1, 1]], result).rows, []);
  assert.throws(() => replay([[1, false]], result), /binary/i);
});

test('constructed demo exposes transient repeated significance only', () => {
  const result = audit(DEFAULT_CONFIG);
  const observed = replay(demoPairs(), result);
  assert.equal(observed.discordant, 100);
  assert.equal(observed.aWins, 50);
  assert.equal(observed.firstCrossings.naive.n, 6);
  assert.equal(observed.firstCrossings.fixed, null);
  assert.equal(observed.firstCrossings.spending, null);
  assert.equal(observed.firstCrossings.anytime, null);
});

test('audit export provides every policy, provenance and unrounded numeric values', () => {
  const result = audit({ ...DEFAULT_CONFIG, horizon: 12, stride: 5 });
  const [header, ...rows] = auditCsv(result).trimEnd().split('\n');
  assert.match(header, /horizon,stride,alpha,alternative/);
  assert.match(header, /null_first,null_cumulative,alt_first,alt_cumulative/);
  assert.equal(rows.length, 12);
  assert.match(rows.at(-1), /^12,5,0\.05,0\.6,anytime,12,/);
});
