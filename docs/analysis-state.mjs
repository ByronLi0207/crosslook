import { parseAlternativeDecimal, parseWholeNumber, scaleDecimal } from './engine.mjs';

function draftForConfig({ horizon, stride, alpha, alternative }) {
  return {
    horizon: String(horizon), stride: String(stride),
    alpha: scaleDecimal(alpha, 2), alternative: scaleDecimal(alternative, 2),
  };
}

function parseAlpha(value) {
  const alpha = scaleDecimal(value, -2);
  // Normalized positive fractions with the same "0." prefix sort by decimal value.
  if (!alpha.startsWith('0.') || alpha < '0.01' || alpha > '0.2') {
    throw new RangeError('The false-positive target must be from 1 to 20 percent.');
  }
  return alpha;
}

function parseField(draft, fieldId, parse) {
  try {
    return parse(draft[fieldId].trim());
  } catch (error) {
    error.fieldId = fieldId;
    throw error;
  }
}

export function parseDesignDraft(draft) {
  return {
    horizon: parseField(draft, 'horizon', value => parseWholeNumber(value, 'Horizon')),
    stride: parseField(draft, 'stride', value => parseWholeNumber(value, 'Look stride')),
    alpha: parseField(draft, 'alpha', parseAlpha),
    alternative: parseField(draft, 'alternative', value => parseAlternativeDecimal(value, -2)),
  };
}

export class AnalysisState {
  #beforeExample;

  constructor(audit, replay) {
    this.current = {
      audit, replay, csv: null, source: 'Synthetic example',
      allowDuplicateCaseIds: false,
      selectedIndex: audit.looks.length - 1, pageIndex: 0,
      draft: draftForConfig(audit.config), designError: null,
    };
  }

  get canUndo() {
    return this.#beforeExample !== undefined;
  }

  async apply(scope, source, load) {
    const { audit, observed, csv, allowDuplicateCaseIds = false } = await load();
    const previous = this.current;
    const example = scope === 'example';
    this.current = {
      audit: audit ?? previous.audit, replay: observed, csv, source,
      allowDuplicateCaseIds,
      selectedIndex: audit ? audit.looks.length - 1 : previous.selectedIndex,
      pageIndex: 0,
      draft: example ? draftForConfig(audit.config) : previous.draft,
      designError: example ? null : previous.designError,
    };
    this.#beforeExample = example ? previous : undefined;
    return Boolean(audit);
  }

  undoExample() {
    if (!this.canUndo) return;
    this.current = this.#beforeExample;
    this.#beforeExample = undefined;
  }
}
