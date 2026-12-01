import { audit, demoPairs, parsePairsCsv, replay } from './engine.mjs';

self.addEventListener('message', ({ data: { id, config, csv, appliedAudit } }) => {
  try {
    const pairs = csv === null ? demoPairs() : parsePairsCsv(csv);
    const design = appliedAudit ?? audit(config);
    const observed = replay(pairs, design);
    self.postMessage(appliedAudit ? { id, observed } : { id, audit: design, observed });
  } catch (error) {
    self.postMessage({ id, error: error.message });
  }
});
