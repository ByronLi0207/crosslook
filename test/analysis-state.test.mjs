import assert from 'node:assert/strict';
import test from 'node:test';
import { AnalysisState, parseDesignDraft } from '../docs/analysis-state.mjs';
import { audit, DEFAULT_CONFIG, demoPairs, parsePairsCsv, replay } from '../docs/engine.mjs';

function initialState() {
  const design = audit({ ...DEFAULT_CONFIG, horizon: 9 });
  return new AnalysisState(design, replay(demoPairs(), design));
}

const exampleCsv = 'a,b\n1,0\n0,1\n';

function exampleResult() {
  const design = audit({ ...DEFAULT_CONFIG, horizon: 10, stride: 2 });
  return { audit: design, observed: replay(parsePairsCsv(exampleCsv), design), csv: exampleCsv };
}

test('loading the example replaces the plan and replay, and Undo restores the prior state', async () => {
  const state = initialState();
  const csv = 'a,b\n0,1\n1,0\n0,1\n';
  const observed = replay(parsePairsCsv(csv), state.current.audit);
  await state.apply('replay', 'Original file', async () => ({ observed, csv }));
  state.current.draft = { ...state.current.draft, horizon: 'abc' };
  state.current.designError = { fieldId: 'horizon', message: 'Horizon must be a whole number.' };
  const previous = state.current;

  const example = exampleResult();
  await state.apply('example', 'Crossing example', async () => example);
  assert.deepEqual(state.current, {
    audit: example.audit, replay: example.observed, csv: exampleCsv, source: 'Crossing example',
    allowDuplicateCaseIds: false,
    selectedIndex: 4, pageIndex: 0, draft: { horizon: '10', stride: '2', alpha: '5', alternative: '60' },
    designError: null,
  });
  const applied = state.current;
  await assert.rejects(state.apply('replay', 'Invalid file', async () => {
    parsePairsCsv('a,b\n0,9\n');
  }), /0 or 1/);
  assert.equal(state.current, applied);
  assert.equal(state.canUndo, true);
  state.undoExample();
  assert.equal(state.current, previous);
  assert.equal(state.canUndo, false);
});

test('a successful design update applies the validated input and keeps later draft edits', async () => {
  const state = initialState();
  await state.apply('example', 'Crossing example', async () => exampleResult());
  state.current.draft = { ...state.current.draft, alternative: '55' };
  const config = parseDesignDraft(state.current.draft);
  const { promise, resolve } = Promise.withResolvers();
  const pending = state.apply('design', state.current.source, () => promise);
  state.current.draft = { ...state.current.draft, alternative: '65' };
  const design = audit(config);
  resolve({ audit: design, observed: replay(parsePairsCsv(exampleCsv), design), csv: exampleCsv });
  await pending;

  assert.equal(Number(state.current.audit.config.alternative), 0.55);
  assert.equal(state.current.draft.alternative, '65');
  assert.equal(state.current.csv, exampleCsv);
  assert.equal(state.current.source, 'Crossing example');
  assert.equal(state.canUndo, false);
});
