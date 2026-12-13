import { describe, expect, test } from 'vitest';
import {
  canPersistInvoiceSequence,
  draftSeqForPersistence,
  draftSeqUpdateForPersistence,
  resolveInvoiceSequenceState,
  shouldFillDefaultInvoiceSequence,
  defaultInvoiceSequence,
} from './invoiceSequence';

describe('resolveInvoiceSequenceState', () => {
  test('blocks on stale taken sequences until the current year finishes loading', () => {
    expect(resolveInvoiceSequenceState({
      invoiceSeqText: '8',
      invoiceYear: 2027,
      takenSequences: [8],
      takenSequencesYear: 2026,
    })).toEqual({
      draftSeq: null,
      helperMessage: '',
      message: 'Checking invoice number...',
      parsedSeq: 8,
      status: 'checking',
    });
  });

  test('keeps invalid text out of the draft sequence', () => {
    expect(resolveInvoiceSequenceState({
      invoiceSeqText: '11.5',
      invoiceYear: 2026,
      takenSequences: [1, 2, 3, 8],
      takenSequencesYear: 2026,
    })).toEqual({
      draftSeq: null,
      helperMessage: '',
      message: 'Invoice number must be a positive integer.',
      parsedSeq: null,
      status: 'invalid',
    });
  });

  test('persists a valid current-year sequence', () => {
    expect(resolveInvoiceSequenceState({
      invoiceSeqText: '9',
      invoiceYear: 2026,
      takenSequences: [1, 2, 3, 8],
      takenSequencesYear: 2026,
    })).toEqual({
      draftSeq: 9,
      helperMessage: '',
      message: '',
      parsedSeq: 9,
      status: 'ready',
    });
  });

  test('accepts a full invoice number when the year matches the invoice date', () => {
    expect(resolveInvoiceSequenceState({
      invoiceSeqText: '11-2026',
      invoiceYear: 2026,
      takenSequences: [1, 2, 3, 8],
      takenSequencesYear: 2026,
    })).toEqual({
      draftSeq: 11,
      helperMessage: 'This skips numbers 9–10, leaving a gap.',
      message: '',
      parsedSeq: 11,
      status: 'ready',
    });
  });

  test('rejects a full invoice number when the year does not match the invoice date', () => {
    expect(resolveInvoiceSequenceState({
      invoiceSeqText: '11-2025',
      invoiceYear: 2026,
      takenSequences: [],
      takenSequencesYear: 2026,
    })).toEqual({
      draftSeq: null,
      helperMessage: '',
      message: 'Invoice number year must match the invoice date year.',
      parsedSeq: null,
      status: 'invalid',
    });
  });
});

describe('canPersistInvoiceSequence', () => {
  test('returns true for a ready sequence state', () => {
    const state = resolveInvoiceSequenceState({
      invoiceSeqText: '9',
      invoiceYear: 2026,
      takenSequences: [1, 2, 3, 8],
      takenSequencesYear: 2026,
    });

    expect(canPersistInvoiceSequence(state)).toBe(true);
  });

  test('returns true for parsed text while sequence validation is still checking', () => {
    const state = resolveInvoiceSequenceState({
      invoiceSeqText: '8',
      invoiceYear: 2027,
      takenSequences: [8],
      takenSequencesYear: 2026,
    });

    expect(canPersistInvoiceSequence(state)).toBe(true);
  });

  test('returns false for invalid invoice-number text', () => {
    const state = resolveInvoiceSequenceState({
      invoiceSeqText: '11.5',
      invoiceYear: 2026,
      takenSequences: [1, 2, 3, 8],
      takenSequencesYear: 2026,
    });

    expect(canPersistInvoiceSequence(state)).toBe(false);
  });
});

describe('draftSeqForPersistence', () => {
  test('uses a parsed positive sequence while duplicate validation is still loading', () => {
    const state = resolveInvoiceSequenceState({
      invoiceSeqText: '11',
      invoiceYear: 2026,
      takenSequences: [],
      takenSequencesYear: null,
    });

    expect(draftSeqForPersistence(state)).toBe(11);
    expect(canPersistInvoiceSequence(state)).toBe(true);
  });

  test('keeps invalid text out of persistence even if parsing found no duplicate yet', () => {
    const state = resolveInvoiceSequenceState({
      invoiceSeqText: '11.5',
      invoiceYear: 2026,
      takenSequences: [],
      takenSequencesYear: null,
    });

    expect(draftSeqForPersistence(state)).toBeNull();
    expect(canPersistInvoiceSequence(state)).toBe(false);
  });
});

describe('draftSeqUpdateForPersistence', () => {
  test('preserves the stored sequence while edited text is invalid', () => {
    const state = resolveInvoiceSequenceState({
      invoiceSeqText: '11.5',
      invoiceYear: 2026,
      takenSequences: [],
      takenSequencesYear: 2026,
    });

    expect(draftSeqUpdateForPersistence(state)).toBeUndefined();
  });

  test('persists a parsed sequence while duplicate validation is loading', () => {
    const state = resolveInvoiceSequenceState({
      invoiceSeqText: '12',
      invoiceYear: 2026,
      takenSequences: [],
      takenSequencesYear: null,
    });

    expect(draftSeqUpdateForPersistence(state)).toBe(12);
  });
});

describe('shouldFillDefaultInvoiceSequence', () => {
  test('fills the default only when the sequence input is blank', () => {
    expect(shouldFillDefaultInvoiceSequence('')).toBe(true);
    expect(shouldFillDefaultInvoiceSequence('   ')).toBe(true);
    expect(shouldFillDefaultInvoiceSequence('11')).toBe(false);
  });
});

describe('defaultInvoiceSequence', () => {
  const base = { invoiceId: 7, invoiceYear: 2026, next: 13, auto: null };

  test('fills an empty box with the next number and remembers it as its own suggestion', () => {
    expect(defaultInvoiceSequence({ ...base, invoiceSeqText: ' ' })).toEqual({
      text: '13',
      auto: { invoiceId: 7, year: 2026, text: '13' },
    });
  });

  test('never replaces a number the person typed, in the same year or another', () => {
    expect(defaultInvoiceSequence({ ...base, invoiceSeqText: '20' })).toEqual({ text: '20', auto: null });
    expect(defaultInvoiceSequence({ ...base, invoiceSeqText: '20', invoiceYear: 2025, next: 3 }))
      .toEqual({ text: '20', auto: null });
  });

  test('a reopened draft still showing the next number counts as a suggestion', () => {
    expect(defaultInvoiceSequence({ ...base, invoiceSeqText: '13' }).auto)
      .toEqual({ invoiceId: 7, year: 2026, text: '13' });
  });

  test('moving the invoice to another year replaces the old year\'s suggestion', () => {
    // Earlier invoices 1 and 2 exist for 2025, so its next number is 3, not 2026's 13.
    const auto = { invoiceId: 7, year: 2026, text: '13' };
    expect(defaultInvoiceSequence({ invoiceSeqText: '13', invoiceId: 7, invoiceYear: 2025, next: 3, auto })).toEqual({
      text: '3',
      auto: { invoiceId: 7, year: 2025, text: '3' },
    });
    // And back again.
    expect(defaultInvoiceSequence({
      invoiceSeqText: '3', invoiceId: 7, invoiceYear: 2026, next: 13, auto: { invoiceId: 7, year: 2025, text: '3' },
    }).text).toBe('13');
  });

  test('a number now kept for earlier invoices is replaced, typed or not', () => {
    // A blank draft was left holding #1; earlier invoices 1 to 9 were then entered.
    expect(defaultInvoiceSequence({ ...base, invoiceSeqText: '1', next: 10, earlierThrough: 9 })).toEqual({
      text: '10',
      auto: { invoiceId: 7, year: 2026, text: '10' },
    });
    expect(defaultInvoiceSequence({ ...base, invoiceSeqText: '9', next: 10, earlierThrough: 9 }).text).toBe('10');
    // Above the earlier invoices, a typed number stays.
    expect(defaultInvoiceSequence({ ...base, invoiceSeqText: '12', next: 10, earlierThrough: 9 }).text).toBe('12');
    // Text the box will flag for another reason is left for the person to fix.
    expect(defaultInvoiceSequence({ ...base, invoiceSeqText: '3-2025', next: 10, earlierThrough: 9 }).text).toBe('3-2025');
  });

  test('a suggestion made for another invoice is ignored', () => {
    const auto = { invoiceId: 6, year: 2026, text: '13' };
    expect(defaultInvoiceSequence({ invoiceSeqText: '13', invoiceId: 7, invoiceYear: 2025, next: 3, auto }).text).toBe('13');
  });
});
