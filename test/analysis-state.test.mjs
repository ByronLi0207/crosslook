import assert from 'node:assert/strict';
import test from 'node:test';
import { AnalysisState, parseDesignDraft } from '../docs/analysis-state.mjs';
import { audit, DEFAULT_CONFIG, demoPairs, parsePairsCsv, replay } from '../docs/engine.mjs';

function initialState() {
  const design = audit({ ...DEFAULT_CONFIG, horizon: 9 });
  return new AnalysisState(design, replay(demoPairs(), design));
}

const presetCsv = 'a,b\n1,0\n0,1\n';

function presetResult() {
  const design = audit({ ...DEFAULT_CONFIG, horizon: 10, stride: 2 });
  return { audit: design, observed: replay(parsePairsCsv(presetCsv), design), csv: presetCsv };
}

test('a preset replaces the draft and Undo restores the applied audit, replay, and view', async () => {
  const state = initialState();
  const csv = 'a,b\n0,1\n1,0\n0,1\n';
  const observed = replay(parsePairsCsv(csv), state.current.audit);
  await state.apply('replay', 'Original file', async () => ({ observed, csv }));
  state.current.draft = { ...state.current.draft, alternative: '55', horizon: 'abc' };
  state.current.designError = { fieldId: 'horizon', message: 'Horizon must be a whole number.' };

  const { promise, resolve } = Promise.withResolvers();
  const pending = state.apply('preset', 'Crossing example', () => promise, 'crossing-example-button');
  // A user can still inspect and page through the applied results while the preset loads.
  state.current.selectedIndex = 2;
  state.current.pageIndex = 1;
  const previous = { ...state.current };
  const preset = presetResult();
  resolve(preset);
  await pending;

  assert.deepEqual(state.current, {
    audit: preset.audit, replay: preset.observed, csv: presetCsv, source: 'Crossing example',
    selectedIndex: 4, pageIndex: 0, draft: { horizon: '10', stride: '2', alpha: '5', alternative: '60' },
    designError: null,
  });
  assert.equal(state.canUndo, true);
  state.current.draft = { ...state.current.draft, alternative: '75' };
  assert.equal(state.undoPreset(), 'crossing-example-button');
  assert.deepEqual(state.current, previous);
  assert.equal(state.canUndo, false);
});

test('invalid inputs leave the applied state, draft, and previous preset Undo available', async () => {
  const state = initialState();
  const previousAudit = state.current.audit;
  await state.apply('preset', 'Crossing example', async () => presetResult(), 'crossing-example-button');
  state.current.draft = { ...state.current.draft, alpha: '0.5' };
  const previous = state.current;
  const snapshot = { ...previous, draft: { ...previous.draft } };

  assert.throws(() => parseDesignDraft(previous.draft), { fieldId: 'alpha' });
  await assert.rejects(state.apply('replay', 'Invalid file', async () => {
    const csv = 'a,b\n0,9\n';
    return { csv, observed: replay(parsePairsCsv(csv), previous.audit) };
  }), /0 or 1/);

  assert.equal(state.current, previous);
  assert.deepEqual(state.current, snapshot);
  assert.equal(state.canUndo, true);
  assert.equal(state.undoPreset(), 'crossing-example-button');
  assert.equal(state.current.audit, previousAudit);
});

test('a successful design update applies the validated input and keeps later draft edits', async () => {
  const state = initialState();
  await state.apply('preset', 'Crossing example', async () => presetResult(), 'crossing-example-button');
  state.current.draft = { ...state.current.draft, alternative: '55' };
  const config = parseDesignDraft(state.current.draft);
  const { promise, resolve } = Promise.withResolvers();
  const pending = state.apply('design', state.current.source, () => promise);
  state.current.draft = { ...state.current.draft, alternative: '65' };
  const design = audit(config);
  resolve({ audit: design, observed: replay(parsePairsCsv(presetCsv), design), csv: presetCsv });
  await pending;

  assert.equal(Number(state.current.audit.config.alternative), 0.55);
  assert.equal(state.current.draft.alternative, '65');
  assert.equal(state.current.csv, presetCsv);
  assert.equal(state.current.source, 'Crossing example');
  assert.equal(state.canUndo, false);
});
