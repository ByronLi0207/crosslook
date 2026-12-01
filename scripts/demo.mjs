import { audit, auditCsv, DEFAULT_CONFIG, demoPairs, replay } from '../docs/engine.mjs';

const result = audit(DEFAULT_CONFIG);
if (process.argv.includes('--csv')) {
  process.stdout.write(auditCsv(result));
} else {
  const observed = replay(demoPairs(), result);
  const pct = value => `${(value * 100).toFixed(2)}%`;
  const { horizon, alpha, alternative } = result.config;
  console.log(`Target ${pct(alpha)}; ${result.looks.length} looks through ${horizon} discordances.`);
  console.log(`               False positive   Power at q=${alternative.toFixed(2)}`);
  for (const [key, label] of [
    ['fixed', 'Final only'], ['naive', 'Repeated'], ['spending', 'Alpha spending'],
    ['anytime', 'Anytime-valid'],
  ]) {
    const { nullRisk, power } = result.policies[key];
    console.log(label.padEnd(15) + pct(nullRisk).padStart(14) + pct(power).padStart(17));
  }
  const crossing = observed.firstCrossings.naive;
  console.log(`Synthetic replay: repeated p-value first rejects at discordance ${crossing.n} (pair ${crossing.pairIndex}).`);
}
