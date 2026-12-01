import { audit, demoPairs, parsePairsCsv, replay } from './engine.mjs';

self.addEventListener('message', ({ data: { id, config, csv } }) => {
  try {
    const pairs = csv === null ? demoPairs() : parsePairsCsv(csv);
    const design = audit(config);
    const observed = replay(pairs, design);
    self.postMessage({ id, audit: design, observed });
  } catch (error) {
    self.postMessage({ id, error: error.message });
  }
});
