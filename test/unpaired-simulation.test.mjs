import assert from 'node:assert/strict';
import test from 'node:test';
import { simulateUnpaired } from '../scripts/unpaired-simulation.mjs';

const looks = [{ aTotal: 2, bTotal: 4 }, { aTotal: 4, bTotal: 6 }];
const baseline = 0.14;
const variant = 0.90;
const alpha = 0.05;

function successes(outcomes) {
  return outcomes.reduce((total, outcome) => total + outcome, 0);
}

function probability(outcomes, rate) {
  return outcomes.reduce((likelihood, outcome) => likelihood * (outcome ? rate : 1 - rate), 1);
}

function pearsonChiSquare(a, b) {
  const aWins = successes(a);
  const bWins = successes(b);
  const wins = aWins + bWins;
  const n = a.length + b.length;
  if (wins === 0 || wins === n) return 0;
  const determinant = aWins * (b.length - bWins) - bWins * (a.length - aWins);
  return n * determinant ** 2 / (a.length * b.length * wins * (n - wins));
}

function blockRatio(a, b, aRate, bRate) {
  const common = (a.length * aRate + b.length * bRate) / (a.length + b.length);
  return probability(a, aRate) * probability(b, bRate)
    / (probability(a, common) * probability(b, common));
}

function exactCrossingRates(aRate, bRate) {
  const result = { naive: 0, fixed: 0, spending: 0, anytime: 0 };
  // R qchisq(1 - c(.05, .03, .02), df = 1) for the two-sided score tests.
  const [nominal, spendFirst, spendFinal] = [3.841458820694126, 4.7092922468851, 5.411894431054338];
  for (let mask = 0; mask < 2 ** 10; mask++) {
    const path = Array.from({ length: 10 }, (_, i) => (mask >> i) & 1);
    const a = path.slice(0, 4);
    const b = path.slice(4);
    const aFirst = a.slice(0, 2);
    const bFirst = b.slice(0, 4);
    const aLast = a.slice(2);
    const bLast = b.slice(4);
    const first = pearsonChiSquare(aFirst, bFirst);
    const final = pearsonChiSquare(a, b);
    const forward = blockRatio(aFirst, bFirst, baseline, variant);
    const reverse = blockRatio(aFirst, bFirst, variant, baseline);
    const firstE = (forward + reverse) / 2;
    const finalE = (forward * blockRatio(aLast, bLast, baseline, variant)
      + reverse * blockRatio(aLast, bLast, variant, baseline)) / 2;
    const weight = probability(a, aRate) * probability(b, bRate);

    if (first >= nominal || final >= nominal) result.naive += weight;
    if (final >= nominal) result.fixed += weight;
    if (first >= spendFirst || final >= spendFinal) result.spending += weight;
    if (Math.max(firstE, finalE) >= 1 / alpha) result.anytime += weight;
  }
  return result;
}

test('simulated crossing rates agree with exact outcome-path enumeration for unequal arms', () => {
  const trials = 100000;
  const simulated = simulateUnpaired(looks, { baseline, variant, alpha, trials, seed: 1807 });
  const exact = {
    falsePositive: exactCrossingRates(baseline, baseline),
    power: exactCrossingRates(baseline, variant),
  };

  for (const [metric, rates] of Object.entries(exact)) {
    for (const [policy, expected] of Object.entries(rates)) {
      const actual = simulated[policy][metric];
      const tolerance = 5 * Math.sqrt(expected * (1 - expected) / trials) + 1 / trials;
      assert.ok(Math.abs(actual - expected) <= tolerance,
        `${policy} ${metric}: simulated ${actual}, exact ${expected}, tolerance ${tolerance}`);
    }
  }
});
