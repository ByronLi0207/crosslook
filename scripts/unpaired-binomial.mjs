export function binomialSampler(n, probability) {
  if (n === 0 || probability === 0) return () => 0;
  if (probability === 1) return () => n;

  const failure = 1 - probability;
  const mode = Math.min(n, Math.floor((n + 1) * probability));
  const tails = new Float64Array(n + 1);
  // Relative masses seeded at the mode keep the initial weight away from underflow.
  tails[mode] = 1;
  for (let k = mode; k > 0; k--) {
    tails[k - 1] = tails[k] * (k * failure / ((n - k + 1) * probability));
  }
  for (let k = mode; k < n; k++) {
    tails[k + 1] = tails[k] * ((n - k) * probability / ((k + 1) * failure));
  }

  // Sum from the small masses toward the large ones on either side.
  let leftMass = 0;
  let rightMass = 0;
  for (let k = 0; k < mode; k++) leftMass += tails[k];
  for (let k = n; k >= mode; k--) rightMass += tails[k];
  const total = leftMass + rightMass;

  // Store the smaller tail at each count to preserve precision near 0 and 1.
  let lower = 0;
  let split = 0;
  for (; split <= n; split++) {
    lower += tails[split];
    if (lower > total / 2) break;
    tails[split] = lower;
  }
  let upper = 0;
  for (let k = n; k >= split; k--) {
    const mass = tails[k];
    tails[k] = upper;
    upper += mass;
  }

  return uniform => {
    if (uniform === 0) return 0;
    const lowerTarget = uniform * total;
    const upperTarget = (1 - uniform) * total;
    let left = 0;
    let right = n;
    while (left < right) {
      const k = Math.floor((left + right) / 2);
      // Search P(X <= k) > u via P(X > k) < 1 - u in the upper tail.
      const crossing = k < split ? tails[k] > lowerTarget : tails[k] < upperTarget;
      if (crossing) right = k;
      else left = k + 1;
    }
    return left;
  };
}
