import { MAX_HORIZON, parseAlternativeDecimal, parseWholeNumber, scaleDecimal } from './engine.mjs';

const countRange = `1 to ${MAX_HORIZON.toLocaleString('en-US')}`;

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

function parseField(draft, fieldId, parse, message) {
  try {
    const raw = draft[fieldId].trim();
    const value = /^[+-]?\d{1,3}(,\d{3})+(\.\d*)?([eE][+-]?\d+)?$/.test(raw)
      ? raw.replaceAll(',', '') : raw;
    return parse(value);
  } catch (cause) {
    const error = new RangeError(message, { cause });
    error.fieldId = fieldId;
    throw error;
  }
}

export function parseDesignDraft(draft) {
  return {
    horizon: parseField(draft, 'horizon', value => parseWholeNumber(value, 'Horizon'),
      `For Horizon, enter a whole number from ${countRange}, such as 100 or 1,000.`),
    stride: parseField(draft, 'stride', value => parseWholeNumber(value, 'Look stride'),
      `For Look every, enter a whole number from ${countRange}, such as 1 or 10.`),
    alpha: parseField(draft, 'alpha', parseAlpha,
      'For the false-positive target, enter a number from 1 to 20. For 5%, enter 5.'),
    alternative: parseField(draft, 'alternative', value => parseAlternativeDecimal(value, -2),
      'For the alternative A win rate, enter a number from 0 to 100. For 60%, enter 60.'),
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
    const { audit, observed, csv, columns, allowDuplicateCaseIds = false } = await load();
    const previous = this.current;
    const example = scope === 'example';
    const inputColumns = scope === 'design' ? previous.columns : columns;
    this.current = {
      audit: audit ?? previous.audit, replay: observed, csv, source,
      ...(inputColumns && { columns: inputColumns }),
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
