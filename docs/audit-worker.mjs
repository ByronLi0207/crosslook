import { audit, demoPairs, DuplicateCaseIdError, readPairsCsv, replay } from './engine.mjs';

self.addEventListener('message', ({ data: { id, config, csv, appliedAudit, allowDuplicateCaseIds } }) => {
  try {
    const { pairs, columns } = csv === null ? { pairs: demoPairs() } : readPairsCsv(csv, { allowDuplicateCaseIds });
    const design = appliedAudit ?? audit(config);
    const observed = replay(pairs, design);
    self.postMessage(appliedAudit ? { id, observed, columns } : { id, audit: design, observed, columns });
  } catch (error) {
    self.postMessage({ id, error: error.message, duplicateCaseId: error instanceof DuplicateCaseIdError });
  }
});
