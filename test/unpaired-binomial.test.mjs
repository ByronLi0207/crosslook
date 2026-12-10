import assert from 'node:assert/strict';
import test from 'node:test';
import { binomialSampler } from '../scripts/unpaired-binomial.mjs';

test('binomial inverse draws follow the CDF of four Bernoulli trials', () => {
  const draw = binomialSampler(4, 0.25);
  // The five outcome masses have numerators 81, 108, 54, 12, 1 over 256.
  for (const [k, numerator] of [81, 189, 243, 255].entries()) {
    assert.equal(draw((numerator - 0.001) / 256), k);
    assert.equal(draw((numerator + 0.001) / 256), k + 1);
  }
});

test('binomial inverse draws skip CDF values equal to the uniform variate', () => {
  const draw = binomialSampler(3, 0.5);
  assert.deepEqual([0, 0.125, 0.5, 0.875].map(draw), [0, 1, 2, 3]);
  assert.equal(binomialSampler(0, 0.6)(0.9), 0);
  assert.equal(binomialSampler(10, 0)(0.9), 0);
  assert.equal(binomialSampler(10, 1)(0), 10);
});

test('million-trial binomial draws match independent R quantiles', () => {
  const draw = binomialSampler(1_000_000, 0.43);
  assert.deepEqual(
    [0, 0.000001, 0.1, 0.5, 0.9, 0.999999, 1 - 2 ** -53].map(draw),
    [0, 427647, 429366, 430000, 430634, 432354, 434066],
  );
  // Use the upper tail in R: qbinom(2^-53, 1e6, 0.43, lower.tail=FALSE).
  // This avoids loss of precision when the lower-tail CDF is nearly one.
});

test('million-trial binomial draws stay accurate at a rare event rate', () => {
  const draw = binomialSampler(1_000_000, 0.000001);
  assert.deepEqual(
    [0.1, 0.5, 0.9, 0.999999, 1 - 2 ** -53].map(draw),
    [0, 1, 2, 9, 17],
  );
});

test('binomial inverse draws retain precision across a rare-event boundary', () => {
  const probability = 0.000001;
  const draw = binomialSampler(1, probability);
  const roundedFailure = 1 - probability;
  assert.ok(1 - roundedFailure > probability);
  assert.equal(draw(roundedFailure), 0);
  assert.equal(draw(roundedFailure + 2 ** -53), 1);
});
