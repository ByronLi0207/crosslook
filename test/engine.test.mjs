import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import {
  alternativeWeightNotice, audit, auditCsv, DEFAULT_CONFIG, demoPairs, exactPValue, formatProbability, logEValue,
  MAX_PAIRS, parseAlternativeDecimal, parseAlternativeRate, parsePairsCsv, replay, scaleDecimal,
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

test('enumerating all short paths agrees for four rules with an off-stride final and spending tie', () => {
  const horizon = 7;
  const alpha = 0.21875;
  const alternative = 0.6875;
  const { looks, policies } = audit({ horizon, stride: 4, alpha, alternative });
  assert.deepEqual(looks, [4, 7]);
  assert.equal(policies.spending.rows[0].nullFirst, alpha * 4 / horizon);

  const paths = Array.from({ length: 2 ** horizon }, (_, mask) => {
    const wins = [0];
    for (let i = 0; i < horizon; i++) wins.push(wins.at(-1) + ((mask >> i) & 1));
    const totalWins = wins.at(-1);
    return { wins, probability: alternative ** totalWins * (1 - alternative) ** (horizon - totalWins) };
  });
  function choose(n, k) {
    let value = 1;
    for (let i = 1; i <= k; i++) value = value * (n + 1 - i) / i;
    return value;
  }

  for (const [name, policy] of Object.entries(policies)) {
    let survivors = paths;
    let cumulativeA = 0;
    let cumulativeB = 0;
    for (const [index, n] of [4, 7].entries()) {
      const score = path => Math.min(path.wins[n], n - path.wins[n]);
      let cutoff = -1;
      let tailCount = 0;
      for (let k = 0; k <= n / 2; k++) {
        tailCount += choose(n, k);
        let admissible;
        switch (name) {
          case 'spending': {
            const proposed = paths.length - survivors.length + survivors.filter(path => score(path) <= k).length;
            admissible = proposed / paths.length <= alpha * n / horizon;
            break;
          }
          case 'anytime':
            admissible = alpha * 2 ** n >= (n + 1) * choose(n, k);
            break;
          default:
            admissible = (name === 'naive' || n === horizon) && 2 * tailCount / 2 ** n <= alpha;
        }
        if (admissible) cutoff = k;
      }
      const hits = survivors.filter(path => score(path) <= cutoff);
      survivors = survivors.filter(path => score(path) > cutoff);
      const row = policy.rows[index];
      const label = `${name}, n=${n}`;
      assert.equal(row.lower, cutoff === -1 ? null : cutoff, label);
      assert.equal(row.upper, cutoff === -1 ? null : n - cutoff, label);
      assert.equal(row.nullFirst, hits.length / paths.length, label);
      assert.equal(row.nullCumulative, 1 - survivors.length / paths.length, label);
      assert.equal(row.altFirst, hits.reduce((sum, path) => sum + path.probability, 0), label);
      assert.equal(row.altCumulative, 1 - survivors.reduce((sum, path) => sum + path.probability, 0), label);
      const firstA = hits.filter(path => path.wins[n] > n / 2).reduce((sum, path) => sum + path.probability, 0);
      const firstB = hits.filter(path => path.wins[n] < n / 2).reduce((sum, path) => sum + path.probability, 0);
      cumulativeA += firstA;
      cumulativeB += firstB;
      assert.equal(row.altFirstA, firstA, label);
      assert.equal(row.altFirstB, firstB, label);
      assert.equal(row.altCumulativeA, cumulativeA, label);
      assert.equal(row.altCumulativeB, cumulativeB, label);
      assert.equal(row.altFirstA + row.altFirstB, row.altFirst, label);
      assert.equal(row.altCumulativeA + row.altCumulativeB, row.altCumulative, label);
    }
    assert.equal(policy.powerA, cumulativeA, name);
    assert.equal(policy.powerB, cumulativeB, name);
  }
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

test('decimal alpha text distinguishes both sides of an inclusive cutoff', () => {
  for (const [horizon, below, at, above, mass] of [
    [5, '0.062499999999999999', '6.25e-2', '0.062500000000000001', 0.0625],
    [6, '0.031249999999999999', '.0312500', '0.031250000000000001', 0.03125],
  ]) {
    for (const [alpha, expected] of [[below, 0], [at, mass], [above, mass]]) {
      const result = audit({ horizon, stride: horizon, alpha });
      for (const name of ['fixed', 'naive', 'spending']) {
        assert.equal(result.policies[name].nullRisk, expected, `${name}, alpha=${alpha}`);
      }
      const canonical = alpha === at ? String(mass) : alpha;
      assert.equal(result.config.alpha, canonical);
      assert.equal(auditCsv(result).split('\n')[1].split(',')[2], canonical);
    }
  }
  assert.equal(audit({ alpha: Number.MIN_VALUE }).config.alpha, Number.MIN_VALUE);
  assert.throws(() => audit({ alpha: '1.000000000000000001' }), /strictly between/i);
});

test('decimal scaling preserves precision through shifts and bounds input size', () => {
  assert.equal(scaleDecimal('6.2499999999999999', -2), '0.062499999999999999');
  assert.equal(scaleDecimal('0.062499999999999999', 2), '6.2499999999999999');
  assert.equal(scaleDecimal('+000.62500E+1'), '6.25');
  assert.equal(scaleDecimal('-000.000'), '0');
  assert.equal(scaleDecimal('1e-1000'), `0.${'0'.repeat(999)}1`);
  for (const value of ['0.05\n', '0x10', '1e-1001', `0.${'1'.repeat(129)}`, '0'.repeat(2049)]) {
    assert.throws(() => scaleDecimal(value), RangeError);
  }
});

test('the cumulative null ceiling compares exact counts and includes equality', () => {
  for (const [alpha, fitsCeiling] of [
    ['0.054687499999999999', false], ['0.0546875', true], ['0.054687500000000001', true],
  ]) {
    const { policies: { naive } } = audit({ horizon: 9, stride: 1, alpha });
    assert.equal(naive.nullRisk, 0.0546875);
    assert.equal(naive.rows[7].fitsCeiling, true);
    assert.equal(naive.rows[8].fitsCeiling, fitsCeiling);
    assert.equal(naive.fitsCeiling, fitsCeiling);
  }
});

test('a tiny positive first crossing equals the mass of two unanimous paths', () => {
  const { policies } = audit({ horizon: 100, stride: 100, alpha: '2e-30', alternative: 0.5 });
  for (const name of ['fixed', 'naive', 'spending']) {
    const [row] = policies[name].rows;
    assert.deepEqual([row.lower, row.upper], [0, 100]);
    assert.equal(row.nullFirst, 2 ** -99);
    assert.equal(row.altFirst, 2 ** -99);
  }
  assert.equal(policies.anytime.rows[0].nullFirst, 0);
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

test('complementing the alternative exchanges directional first-crossing probabilities', () => {
  const config = { horizon: 39, stride: 4, alpha: 0.15, alternative: '0.73' };
  const { policies } = audit(config);
  const mirror = audit({ ...config, alternative: '0.27' });
  for (const [name, policy] of Object.entries(policies)) {
    const mirrored = mirror.policies[name];
    for (const [index, row] of policy.rows.entries()) {
      const other = mirrored.rows[index];
      close(row.altFirstA, other.altFirstB);
      close(row.altFirstB, other.altFirstA);
      close(row.altCumulativeA, other.altCumulativeB);
      close(row.altCumulativeB, other.altCumulativeA);
    }
    close(policy.powerA + policy.powerB, policy.power);
    close(policy.powerA, mirrored.powerB);
    close(policy.powerB, mirrored.powerA);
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
    assert.deepEqual(policy.powerEndpoints, { total: 'one', a: 'one', b: 'zero' });
    assert.equal(formatProbability(policy.power, policy.powerEndpoints.total), '100.00%');
    assert.equal(formatProbability(policy.powerB, policy.powerEndpoints.b), '0.00%');
  }
  assert.equal(exactPValue(1000, 1000), 2 ** -999);
  assert.ok(Number.isFinite(logEValue(1000, 500)));
});

test('maximum-horizon power can round to one while a positive-probability path survives', () => {
  const horizon = 1000;
  const result = audit({ horizon, stride: 1, alpha: 0.05, alternative: 0.8 });
  const alternatingPairs = Array.from({ length: horizon }, (_, index) => index % 2 === 0 ? [1, 0] : [0, 1]);
  const observed = replay(alternatingPairs, result);
  assert.equal(observed.monitored, horizon);
  for (const [name, policy] of Object.entries(result.policies)) {
    assert.equal(observed.firstCrossings[name], null, name);
    assert.equal(policy.power, 1, name);
    assert.equal(policy.rows.at(-1).altEndpoints.total, 'interior', name);
    assert.equal(formatProbability(policy.power, policy.powerEndpoints.total), '>99.99%', name);
  }
});

test('rounded null risk uses the exact survivor count to distinguish certainty', () => {
  const { policies: { naive } } = audit({ horizon: 128, stride: 1, alpha: 0.99999 });
  assert.equal(naive.nullRisk, 1);
  assert.equal(naive.rows.at(-1).nullEndpoint, 'interior');
  assert.equal(formatProbability(naive.nullRisk, naive.nullEndpoint), '>99.99%');
});

test('an interior alternative can underflow in one direction without making that crossing impossible', () => {
  const config = { horizon: 9, stride: 9, alpha: 0.05 };
  const interior = audit({ ...config, alternative: '1e-400' });
  const zero = audit({ ...config, alternative: 0 });
  for (const [name, policy] of Object.entries(interior.policies)) {
    assert.equal(policy.powerA, 0, name);
    assert.deepEqual(policy.powerEndpoints, { total: 'interior', a: 'interior', b: 'interior' }, name);
    assert.equal(formatProbability(policy.powerA, policy.powerEndpoints.a), '<0.01%', name);
    assert.equal(formatProbability(policy.powerB, policy.powerEndpoints.b), '>99.99%', name);
    assert.deepEqual(zero.policies[name].powerEndpoints, { total: 'one', a: 'zero', b: 'one' }, name);
  }
  const impossible = audit({ ...config, horizon: 1, alternative: 0.8 });
  for (const [name, policy] of Object.entries(impossible.policies)) {
    assert.deepEqual(policy.powerEndpoints, { total: 'zero', a: 'zero', b: 'zero' }, name);
    assert.equal(formatProbability(policy.power, policy.powerEndpoints.total), '0.00%', name);
  }
});

test('configuration and counts reject invalid values', () => {
  for (const patch of [
    { horizon: 0 }, { horizon: 1001 }, { horizon: 2.5 }, { stride: -1 },
    { alpha: 1 }, { alpha: 0 }, { alpha: NaN }, { alternative: 1.1 },
    { alternative: '1.000000000000000001' }, { alternative: '-1e-400' }, { alternative: 'not a rate' },
  ]) assert.throws(() => audit({ ...DEFAULT_CONFIG, ...patch }), RangeError);
  assert.throws(() => exactPValue(4, 5), RangeError);
  assert.throws(() => logEValue(3, -1), RangeError);
});

test('alternative entries preserve exact decimal text through percentage conversion', () => {
  const exact = '0.999999999999999999';
  assert.equal(parseAlternativeDecimal('99.9999999999999999', -2), exact);
  assert.equal(parseAlternativeRate('75', -2), 0.75);
  assert.match(alternativeWeightNotice(exact), /A-win weight rounds to 1 in binary64/);
  assert.match(alternativeWeightNotice('1e-18'), /B-win weight rounds to 1 in binary64/);
  assert.match(alternativeWeightNotice('1e-400'), /A-win weight underflows to 0 in binary64/);
  for (const alternative of [0.6, '0', '1']) assert.equal(alternativeWeightNotice(alternative), '');
});

test('bounded CSV parser preserves order and explains malformed input', () => {
  assert.deepEqual(parsePairsCsv('\uFEFF\r\n A , " B " \r\n1,0\r\n\r\n"0","1"\r\n1,1\r\n'), [
    [1, 0], [0, 1], [1, 1],
  ]);
  assert.throws(() => parsePairsCsv('a,b\n'), /at least one/i);
  assert.deepEqual(parsePairsCsv('b,a\n1,0'), [[0, 1]]);
  assert.throws(() => parsePairsCsv('a,b\n1,0\n1,maybe'), /line 3/i);
  assert.throws(() => parsePairsCsv('a,b\n' + '1,0\n'.repeat(MAX_PAIRS + 1)), /100000|100,000/);
});

test('paired CSV points to a missing header and reports unmatched row widths', () => {
  assert.throws(() => parsePairsCsv('a,status\n1,0'), /Line 1, column 1: missing required header b/i);
  assert.throws(() => parsePairsCsv('a,b,ticket\n1,0'), /Line 2, column 3 \(ticket\).*missing field/i);
});

test('paired CSV identifies a missing or invalid outcome at its physical line and column', () => {
  assert.throws(() => parsePairsCsv('a,b\r\n1,0\r\n\r\n1,\r\n'), /Line 4, column 2 \(b\).*expected 0 or 1/i);
  assert.throws(() => parsePairsCsv('a,b\n1'), /Line 2, column 2 \(b\).*missing field/i);
  assert.throws(() => parsePairsCsv('a,b\n"1,000",0'), /Line 2, column 1 \(a\).*expected 0 or 1/i);
  assert.throws(() => parsePairsCsv('a,b\n0,"1'), /Line 2, column 2 \(b\).*quoted field/i);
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

test('the crossing example preserves original rows and separates observed from monitored pairs', () => {
  const text = readFileSync(new URL('../docs/replay-pairs.csv', import.meta.url), 'utf8');
  const observed = replay(parsePairsCsv(text), audit({ horizon: 10, stride: 2 }));
  assert.equal(observed.pairCount, 14);
  assert.equal(observed.concordant, 2);
  assert.equal(observed.discordant, 12);
  assert.equal(observed.monitored, 10);
  assert.deepEqual([observed.aWins, observed.bWins], [8, 4]);
  assert.deepEqual([observed.monitoredAWins, observed.monitoredBWins], [6, 4]);
  assert.deepEqual(observed.rows.map(row => row.n), [2, 4, 6, 8, 10]);
  assert.deepEqual(observed.firstCrossings, {
    fixed: null,
    naive: { n: 6, pairIndex: 7, aWins: 6 },
    spending: null,
    anytime: null,
  });
});

test('audit export appends directional probabilities and cumulative endpoint flags', () => {
  const result = audit({ ...DEFAULT_CONFIG, horizon: 12, stride: 5 });
  const [header, ...rows] = auditCsv(result).trimEnd().split('\n');
  assert.deepEqual(header.split(','), [
    'horizon', 'stride', 'alpha', 'alternative', 'policy', 'discordances', 'lower_a_wins',
    'upper_a_wins', 'null_first', 'null_cumulative', 'alt_first', 'alt_cumulative',
    'alt_first_a', 'alt_first_b', 'alt_cumulative_a', 'alt_cumulative_b',
    'null_endpoint', 'alt_endpoint', 'alt_endpoint_a', 'alt_endpoint_b', 'fits_ceiling',
  ]);
  assert.equal(rows.length, 12);
  assert.ok(rows.every(row => row.split(',').length === 21));
  assert.match(rows.at(-1), /^12,5,0\.05,0\.6,anytime,12,/);
  const tinyAlpha = auditCsv(audit({ horizon: 1, alpha: 1e-7 }));
  assert.equal(tinyAlpha.split('\n')[1].split(',')[2], '0.0000001');

  const csv = options => auditCsv(audit(options)).trimEnd().split('\n').slice(1).map(line => line.split(','));
  const naive = csv({ horizon: 3, stride: 1, alpha: 0.5, alternative: 0.75 }).filter(row => row[4] === 'naive');
  assert.deepEqual(naive[1].slice(12), ['0.5625', '0.0625', '0.5625', '0.0625', ...Array(4).fill('interior'), 'true']);
  assert.deepEqual(naive[2].slice(12), ['0', '0', '0.5625', '0.0625', ...Array(4).fill('interior'), 'true']);
  const underflow = csv({ horizon: 9, stride: 9, alternative: '1e-400' })[0];
  assert.deepEqual(underflow.slice(12), ['0', '1', '0', '1', ...Array(4).fill('interior'), 'true']);
  const deterministic = csv({ horizon: 9, stride: 9, alternative: 0 })[0];
  assert.deepEqual(deterministic.slice(12), ['0', '1', '0', '1', 'interior', 'one', 'zero', 'one', 'true']);
  const aboveCeiling = csv({ horizon: 9, stride: 1, alpha: '0.054687499999999999' })
    .find(row => row[4] === 'naive' && row[5] === '9');
  assert.equal(aboveCeiling[9], '0.0546875');
  assert.equal(aboveCeiling.at(-1), 'false');
});
