import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { audit, parsePairsCsv, replay } from '../docs/engine.mjs';

test('the crossing example preserves original rows and separates observed from monitored pairs', () => {
  const text = readFileSync(new URL('../docs/replay-pairs.csv', import.meta.url), 'utf8');
  const observed = replay(parsePairsCsv(text), audit({ horizon: 10, stride: 2 }));
  assert.equal(observed.pairCount, 14);
  assert.equal(observed.concordant, 2);
  assert.equal(observed.discordant, 12);
  assert.equal(observed.monitored, 10);
  assert.deepEqual([observed.aWins, observed.bWins], [8, 4]);
  assert.deepEqual([observed.monitoredAWins, observed.monitoredBWins], [6, 4]);
  assert.deepEqual(observed.rows.map(row => row.n), [2, 4, 6, 8, 10]);
  assert.deepEqual(observed.firstCrossings, {
    fixed: null,
    naive: { n: 6, pairIndex: 7, aWins: 6 },
    spending: null,
    anytime: null,
  });
});
