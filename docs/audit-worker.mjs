import { audit, demoPairs, DuplicateCaseIdError, parsePairsCsv, replay } from './engine.mjs';

self.addEventListener('message', ({ data: { id, config, csv, appliedAudit, allowDuplicateCaseIds } }) => {
  try {
    const pairs = csv === null ? demoPairs() : parsePairsCsv(csv, { allowDuplicateCaseIds });
    const design = appliedAudit ?? audit(config);
    const observed = replay(pairs, design);
    self.postMessage(appliedAudit ? { id, observed } : { id, audit: design, observed });
  } catch (error) {
    self.postMessage({ id, error: error.message, duplicateCaseId: error instanceof DuplicateCaseIdError });
  }
});
