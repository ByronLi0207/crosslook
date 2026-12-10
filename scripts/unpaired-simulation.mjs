import { binomialSampler } from './unpaired-binomial.mjs';

// Numerical Recipes' complementary error function approximation, evaluated in
// log space so that small per-look alpha budgets do not lose their tail.
const ERFC_COEFFICIENTS = [
  0.17087277, -0.82215223, 1.48851587, -1.13520398, 0.27886807,
  -0.18628806, 0.09678418, 0.37409196, 1.00002368,
];

function normalCutoff(logAlpha) {
  let lower = 0;
  let upper = 40;
  for (let iteration = 0; iteration < 48; iteration++) {
    const z = (lower + upper) / 2;
    const x = z / Math.SQRT2;
    const t = 1 / (1 + x / 2);
    const series = ERFC_COEFFICIENTS.reduce((sum, coefficient) => coefficient + t * sum, 0);
    const logTwoSidedP = Math.log(t) - x * x - 1.26551223 + t * series;
    if (logTwoSidedP > logAlpha) lower = z;
    else upper = z;
  }
  return upper;
}

function uniformGenerator(seed) {
  let state = seed;
  return () => {
    state ^= state << 13;
    state ^= state >>> 17;
    state ^= state << 5;
    return (state >>> 0) / 2 ** 32;
  };
}

function logBet(aSize, bSize, aRate, bRate) {
  if (aSize === 0 || bSize === 0) return { aHit: 0, aMiss: 0, bHit: 0, bMiss: 0 };
  // The denominator uses the size-weighted common rates for this fresh block.
  // Under any common Bernoulli rate, weighted AM-GM bounds the expected LR by 1.
  const size = aSize + bSize;
  const pooledHit = Math.log((aSize * aRate + bSize * bRate) / size);
  const pooledMiss = Math.log((aSize * (1 - aRate) + bSize * (1 - bRate)) / size);
  return {
    aHit: Math.log(aRate) - pooledHit,
    aMiss: Math.log1p(-aRate) - pooledMiss,
    bHit: Math.log(bRate) - pooledHit,
    bMiss: Math.log1p(-bRate) - pooledMiss,
  };
}

function logIncrement(bet, aHits, bHits, aSize, bSize) {
  return aHits * bet.aHit + (aSize - aHits) * bet.aMiss
    + bHits * bet.bHit + (bSize - bHits) * bet.bMiss;
}

function pooledZ(aHits, bHits, aTotal, bTotal) {
  const participants = aTotal + bTotal;
  const hits = aHits + bHits;
  if (hits === 0 || hits === participants) return 0;
  const pooledVariance = (hits / participants) * ((participants - hits) / participants);
  const difference = (aHits * bTotal - bHits * aTotal) / (aTotal * bTotal);
  return Math.abs(difference) / Math.sqrt(pooledVariance * (1 / aTotal + 1 / bTotal));
}

function simulateScenario(looks, uniform, trials, useVariant, nominalCutoff, logThreshold) {
  const counts = { fixed: 0, naive: 0, spending: 0, anytime: 0 };
  for (let trial = 0; trial < trials; trial++) {
    let aHits = 0;
    let bHits = 0;
    let forward = 0;
    let reverse = 0;
    let z = 0;
    let naive = false;
    let spending = false;
    let anytime = false;
    for (const look of looks) {
      const { aTotal, bTotal, aSize, bSize, drawA, drawB, drawVariant } = look;
      const aNew = drawA(uniform());
      const bNew = (useVariant ? drawVariant : drawB)(uniform());
      aHits += aNew;
      bHits += bNew;
      z = pooledZ(aHits, bHits, aTotal, bTotal);
      naive ||= z >= nominalCutoff;
      spending ||= z >= look.spendingCutoff;
      if (!anytime) {
        forward += logIncrement(look.forward, aNew, bNew, aSize, bSize);
        reverse += logIncrement(look.reverse, aNew, bNew, aSize, bSize);
        const logMixture = Math.max(forward, reverse) + Math.log1p(Math.exp(-Math.abs(forward - reverse))) - Math.LN2;
        anytime = logMixture >= logThreshold;
      }
    }
    counts.fixed += Number(z >= nominalCutoff);
    counts.naive += Number(naive);
    counts.spending += Number(spending);
    counts.anytime += Number(anytime);
  }
  return counts;
}

export function simulateUnpaired(schedule, { baseline, variant, alpha, trials, seed }) {
  const end = schedule.at(-1);
  const finalTotal = end.aTotal + end.bTotal;
  const logAlpha = Math.log(alpha);
  let previousA = 0;
  let previousB = 0;
  const looks = schedule.map(({ aTotal, bTotal }) => {
    const aSize = aTotal - previousA;
    const bSize = bTotal - previousB;
    previousA = aTotal;
    previousB = bTotal;
    const spend = (aSize + bSize) / finalTotal;
    return {
      aTotal, bTotal, aSize, bSize,
      drawA: binomialSampler(aSize, baseline),
      drawB: binomialSampler(bSize, baseline),
      drawVariant: binomialSampler(bSize, variant),
      spendingCutoff: normalCutoff(logAlpha + Math.log(spend)),
      forward: logBet(aSize, bSize, baseline, variant),
      reverse: logBet(aSize, bSize, variant, baseline),
    };
  });
  const uniform = uniformGenerator(seed);
  const nominalCutoff = normalCutoff(logAlpha);
  const nullCounts = simulateScenario(looks, uniform, trials, false, nominalCutoff, -logAlpha);
  const alternativeCounts = simulateScenario(looks, uniform, trials, true, nominalCutoff, -logAlpha);
  return Object.fromEntries(Object.keys(nullCounts).map(rule => [rule, {
    falsePositive: nullCounts[rule] / trials,
    power: alternativeCounts[rule] / trials,
  }]));
}
