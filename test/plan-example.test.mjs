import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { audit } from '../docs/engine.mjs';
import * as planning from '../scripts/plan-example.mjs';

function planCommand(...args) {
  const script = fileURLToPath(new URL('../scripts/plan-example.mjs', import.meta.url));
  return spawnSync(process.execPath, [script, ...args], { encoding: 'utf8' });
}

function close(actual, expected, label, tolerance = 1e-14) {
  assert.ok(Math.abs(actual - expected) <= tolerance, `${label}: ${actual} != ${expected}`);
}

test('the 20-case hand check needs ten discordances for the final-only rejection tails', () => {
  const design = audit({ horizon: 10, stride: 1, alpha: 0.05, alternative: 0.6 });
  const { reachHorizon, results } = planning.summarizeCaseCap(design, 0.4, 20);
  const final = results.find(row => row.policy === 'fixed');
  const { lower, upper } = design.policies.fixed.rows.at(-1);
  assert.deepEqual([lower, upper], [1, 9]);

  // Sum choose(20, d) * 2**d * 3**(20-d) / 5**20 over d = 10, ..., 20.
  const expectedReach = 23332862537728 / 95367431640625;
  // Under q = 3/5 the final rule rejects at 0, 1, 9 or 10 A wins.
  const expectedPower = (2 ** 10 + 10 * 3 * 2 ** 9 + 10 * 3 ** 9 * 2 + 3 ** 10) / 5 ** 10;
  close(reachHorizon, expectedReach, 'chance of reaching ten discordances');
  close(final.nullRisk, 22 / 2 ** 10, 'null risk');
  close(final.power, expectedPower, 'power through ten discordances');
  close(final.powerByCaseCap, expectedReach * expectedPower, 'power by twenty cases');
  assert.equal(final.expectedDiscordances, 10);
});

test('the 250-case plan reproduces independent power and ceiling calculations', () => {
  const design = audit({ horizon: 100, stride: 1, alpha: 0.05, alternative: 0.6 });
  const { reachHorizon, results } = planning.summarizeCaseCap(design, 0.4, 250);

  // Reference values use integer sign-path weights (1:1 and 3:2). Sum the
  // surviving mass at each look, then average cumulative power at min(D, 100)
  // over the exact Binomial(250, 2/5) mass. Sum survival at looks 0 to 99
  // for expected discordances without the case cap.
  const reference = [
    ['fixed', [100, 39, 61], [39, 61], 0.03520020021770481, 0.46209338234839364, 100, 0.24214394083287846],
    ['naive', [6, 0, 6], [39, 61], 0.22731490842040225, 0.6695879639069707, 60.858577510819366, 0.6587458922941246],
    ['spending', [9, 0, 9], [37, 63], 0.04921384657831821, 0.4287531725426464, 83.0079557799259, 0.4117902694100913],
    ['anytime', [8, 0, 8], [34, 66], 0.02757620498886203, 0.23566603245447548, 88.66729404068295, 0.22690549897707146],
  ];
  close(reachHorizon, 0.5240151668095409, 'chance of reaching 100 discordances');
  assert.deepEqual(results.filter(row => row.fitsCeiling).map(row => row.policy), ['fixed', 'spending', 'anytime']);

  for (const [policy, first, last, risk, power, expected, cappedPower] of reference) {
    const { rows } = design.policies[policy];
    const { n, lower, upper } = rows.find(row => row.lower !== null);
    assert.deepEqual([n, lower, upper], first, `${policy} first boundary`);
    assert.deepEqual([rows.at(-1).lower, rows.at(-1).upper], last, `${policy} final boundary`);
    const result = results.find(row => row.policy === policy);
    close(result.nullRisk, risk, `${policy} attained null risk`);
    close(result.power, power, `${policy} horizon power`);
    close(result.expectedDiscordances, expected, `${policy} expected discordances`, 1e-12);
    close(result.powerByCaseCap, cappedPower, `${policy} capped power`);
  }
});

test('large case caps retain binomial mass near the discordance horizon', () => {
  // R pbinom(horizon - 1, caseCap, 0.4, lower.tail = FALSE).
  const checks = [
    [2000, 800, 0.50849672947714908],
    [2500, 1000, 0.50759986140644098],
  ];
  for (const [caseCap, horizon, expectedReach] of checks) {
    const design = audit({ horizon, stride: horizon });
    const { reachHorizon, results } = planning.summarizeCaseCap(design, 0.4, caseCap);
    const final = results.find(row => row.policy === 'fixed');
    close(reachHorizon, expectedReach, `chance of reaching ${horizon} discordances`);
    close(final.powerByCaseCap, expectedReach * final.power, 'capped final-look power');
  }
});

test('zero and one discordance probabilities give deterministic reach and capped power', () => {
  const design = audit({ horizon: 10 });
  const none = planning.summarizeCaseCap(design, 0, 20);
  assert.equal(none.reachHorizon, 0);
  assert.ok(none.results.every(row => row.powerByCaseCap === 0));

  const insufficient = planning.summarizeCaseCap(design, 1, 9);
  assert.equal(insufficient.reachHorizon, 0);
  assert.equal(insufficient.results.find(row => row.policy === 'fixed').powerByCaseCap, 0);
  assert.equal(insufficient.results.find(row => row.policy === 'naive').powerByCaseCap,
    design.policies.naive.rows[8].altCumulative);

  const enough = planning.summarizeCaseCap(design, 1, 10);
  assert.equal(enough.reachHorizon, 1);
  assert.ok(enough.results.every(row => row.powerByCaseCap === row.power));
});

test('the planning ceiling distinguishes equal and slightly lower decimal targets', () => {
  for (const [alpha, fitsCeiling] of [['0.054687499999999999', false], ['0.0546875', true]]) {
    const design = audit({ horizon: 9, alpha });
    const { results } = planning.summarizeCaseCap(design, 0.4, 20);
    const repeated = results.find(row => row.policy === 'naive');
    assert.equal(repeated.nullRisk, 0.0546875);
    assert.equal(repeated.fitsCeiling, fitsCeiling, `alpha ${alpha}`);
  }
});

test('the planning command labels uncapped expectations and displays all four comparisons', () => {
  const result = planCommand();
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /discordance indicators are independent of the sequence of discordant signs/i);
  assert.match(result.stdout, /Chance of reaching the horizon by the case cap: 52\.40%\./);
  assert.match(result.stdout, /Expected discordances without case cap/);
  const table = result.stdout.split('\n')
    .filter(line => line.startsWith('│'))
    .map(line => line.split('│').slice(2, -1).map(cell => cell.trim().replace(/^'|'$/g, '')));
  assert.deepEqual(table.slice(1), [
    ['Final look only', '3.52%', 'Yes', '46.21%', '100.00', '24.21%'],
    ['Repeated peeking', '22.73%', 'No', '66.96%', '60.86', '65.87%'],
    ['Alpha spending', '4.92%', 'Yes', '42.88%', '83.01', '41.18%'],
    ['Anytime-valid', '2.76%', 'Yes', '23.57%', '88.67', '22.69%'],
  ]);
});

test('the planning command accepts alternate inputs and preserves the exact ceiling', () => {
  const result = planCommand('--pilot-discordance', '0.5', '--paired-lift', '0.2',
    '--case-cap', '20', '--horizon', '10', '--stride', '4', '--alpha', '0.04');
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /Pilot discordance 50\.00%, paired lift 20\.00%, q=0\.70\./);
  assert.match(result.stdout, /Horizon 10, look stride 4, case cap 20, null-risk ceiling 4\.00%\./);
  assert.match(result.stdout, /Chance of reaching the horizon by the case cap: 58\.81%\./);

  const lowerCeiling = planCommand('--horizon', '9', '--alpha', '0.054687499999999999');
  assert.equal(lowerCeiling.status, 0, lowerCeiling.stderr);
  assert.match(lowerCeiling.stdout, /null-risk ceiling 5\.4687499999999999%\./);
  assert.match(lowerCeiling.stdout, /'Repeated peeking'\s*│\s*'5\.47%'\s*│\s*'No'/);
});

test('the planning command validates the case cap and the implied discordant A-win rate', () => {
  const fractionalCap = planCommand('--case-cap', '2.5');
  assert.equal(fractionalCap.status, 1);
  assert.match(fractionalCap.stderr, /Case cap must be a whole number/);

  const excessiveLift = planCommand('--pilot-discordance', '0.4', '--paired-lift', '0.400000000000000001');
  assert.equal(excessiveLift.status, 1);
  assert.match(excessiveLift.stderr, /Paired lift must be between/);
});
