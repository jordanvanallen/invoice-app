import { describe, expect, test } from 'vitest';
import { EARLIER_LIST_MAX, type EarlierInvoice } from '../earlierInvoices';
import {
  canAddEarlierGridRow,
  earlierGridAmount,
  earlierGridEntries,
  earlierGridRowAmounts,
  earlierGridRows,
  nextEarlierGridRow,
} from './earlierInvoiceGrid';

const saved = (seq: number, subtotalCents: number, over: Partial<EarlierInvoice> = {}): EarlierInvoice => ({
  id: seq, year: 2026, seq, issueDate: '', subtotalCents, taxRateBp: 1300,
  taxCents: Math.round(subtotalCents * 0.13), totalCents: subtotalCents + Math.round(subtotalCents * 0.13),
  ...over,
});

describe('earlier invoice grid rows', () => {
  test('lists every number before the first in-app invoice, filled from what is saved', () => {
    expect(earlierGridRows(4, [saved(2, 121_600, { issueDate: '2026-02-06' })])).toEqual([
      { seq: 1, issueDate: '', amountText: '' },
      { seq: 2, issueDate: '2026-02-06', amountText: '1216.00' },
      { seq: 3, issueDate: '', amountText: '' },
    ]);
  });

  test('has no rows when the first in-app invoice is number 1', () => {
    expect(earlierGridRows(1, [])).toEqual([]);
  });

  test('without an in-app invoice, shows every number so far and one blank row for the next', () => {
    expect(earlierGridRows(null, [])).toEqual([{ seq: 1, issueDate: '', amountText: '' }]);
    // #2 was skipped: it stays on the list, blank, so it can be filled in later.
    expect(earlierGridRows(null, [saved(1, 100), saved(3, 300)]).map((row) => row.seq)).toEqual([1, 2, 3, 4]);
    expect(nextEarlierGridRow(earlierGridRows(null, [saved(3, 300)]))).toEqual({ seq: 5, issueDate: '', amountText: '' });
  });

  test('keeps a saved row that is no longer before the first in-app invoice so it can be fixed', () => {
    expect(earlierGridRows(3, [saved(5, 500)]).map((row) => row.seq)).toEqual([1, 2, 5]);
  });
});

describe('earlier invoice grid amounts', () => {
  test('reads typed dollars as cents, blank as not entered, and nonsense as invalid', () => {
    expect(earlierGridAmount('1,330.00')).toBe(133_000);
    expect(earlierGridAmount(' $45 ')).toBe(4_500);
    expect(earlierGridAmount('0')).toBe(0);
    expect(earlierGridAmount('   ')).toBeNull();
    expect(earlierGridAmount('12.345')).toBe('invalid');
    expect(earlierGridAmount('-5')).toBe('invalid');
    expect(earlierGridAmount('abc')).toBe('invalid');
  });

  test('keeps the saved tax for an unchanged amount and uses the current rate otherwise', () => {
    const kept = saved(1, 10_000, { taxRateBp: 1300, taxCents: 1_300, totalCents: 11_300 });

    expect(earlierGridRowAmounts({ seq: 1, issueDate: '', amountText: '100.00' }, kept, 1500))
      .toEqual({ subtotalCents: 10_000, taxCents: 1_300, totalCents: 11_300 });
    expect(earlierGridRowAmounts({ seq: 1, issueDate: '', amountText: '200.00' }, kept, 1500))
      .toEqual({ subtotalCents: 20_000, taxCents: 3_000, totalCents: 23_000 });
    expect(earlierGridRowAmounts({ seq: 2, issueDate: '', amountText: '200.00' }, undefined, 0))
      .toEqual({ subtotalCents: 20_000, taxCents: 0, totalCents: 20_000 });
    expect(earlierGridRowAmounts({ seq: 2, issueDate: '', amountText: '' }, undefined, 1300)).toBeNull();
    expect(earlierGridRowAmounts({ seq: 2, issueDate: '', amountText: 'x' }, undefined, 1300)).toBeNull();
  });
});

describe('earlier invoice grid entries', () => {
  test('saves only rows with an amount', () => {
    expect(earlierGridEntries(2026, [
      { seq: 1, issueDate: '2026-01-23', amountText: '1330.00' },
      { seq: 2, issueDate: '', amountText: '' },
      { seq: 3, issueDate: '', amountText: '0.00' },
    ], 10)).toEqual({
      entries: [
        { seq: 1, issueDate: '2026-01-23', subtotalCents: 133_000 },
        { seq: 3, issueDate: '', subtotalCents: 0 },
      ],
      problems: [],
    });
  });

  test('reports an unreadable amount, a date without an amount, and a date in another year', () => {
    const { entries, problems } = earlierGridEntries(2026, [
      { seq: 1, issueDate: '', amountText: 'abc' },
      { seq: 2, issueDate: '2026-02-06', amountText: '' },
      { seq: 3, issueDate: '2025-02-06', amountText: '10' },
    ], 10);

    expect(entries.map((entry) => entry.seq)).toEqual([3]);
    expect(problems).toEqual([
      { seq: 1, field: 'subtotalCents', message: 'Enter the amount for invoice #1 as dollars and cents, like 1330.00.' },
      { seq: 2, field: 'subtotalCents', message: 'Enter an amount for invoice #2, or clear its date.' },
      { seq: 3, field: 'issueDate', message: 'The date for invoice #3 must be in 2026.' },
    ]);
  });

  test('reports a row that is not before the first in-app invoice', () => {
    expect(earlierGridEntries(2026, [{ seq: 5, issueDate: '', amountText: '10' }], 3).problems).toEqual([
      { seq: 5, field: 'seq', message: 'Invoice #5 is not before #3, the first 2026 invoice made in this app.' },
    ]);
  });
});

describe('a first in-app number too high to list every number before it', () => {
  // Someone numbering invoices 2026001 has not skipped two million invoices.
  const first = 2_026_001;

  test('the grid shows the saved rows and one blank row instead of every number', () => {
    expect(earlierGridRows(first, [])).toEqual([{ seq: 1, issueDate: '', amountText: '' }]);
    // A number skipped earlier (#1 and #2 here) stays on the list so it can still be filled in.
    const rows = earlierGridRows(first, [saved(3, 1000)]);
    expect(rows.map((row) => row.seq)).toEqual([1, 2, 3, 4]);
    expect(rows.map((row) => row.amountText)).toEqual(['', '', '10.00', '']);
  });

  test('a skipped number stays on the list however many numbers have been saved after it', () => {
    const many = Array.from({ length: 600 }, (_, index) => index + 1)
      .filter((seq) => seq !== 2)
      .map((seq) => saved(seq, 1000));
    for (const firstInApp of [null, first]) {
      const rows = earlierGridRows(firstInApp, many);
      expect(rows).toHaveLength(601); // 599 saved, #2 blank, and the next number
      expect(rows[1]).toEqual({ seq: 2, issueDate: '', amountText: '' });
      expect(rows.at(-1)?.seq).toBe(601);
    }
  });

  test('a numbering scheme with a huge first number lists only what was saved and the next', () => {
    expect(earlierGridRows(null, [saved(2_026_001, 1000)]).map((row) => row.seq)).toEqual([2_026_001, 2_026_002]);
  });

  test('rows can be added up to the number before the first in-app invoice, and no further', () => {
    expect(canAddEarlierGridRow(first, earlierGridRows(first, []))).toBe(true);
    expect(canAddEarlierGridRow(first, [{ seq: first - 1, issueDate: '', amountText: '' }])).toBe(false);
  });

  test('a listed year has no add button, and a year with no in-app invoice always has one', () => {
    expect(canAddEarlierGridRow(10, earlierGridRows(10, []))).toBe(false);
    expect(canAddEarlierGridRow(null, earlierGridRows(null, []))).toBe(true);
  });

  test('the listing limit itself is still listed in full', () => {
    expect(earlierGridRows(EARLIER_LIST_MAX + 1, [])).toHaveLength(EARLIER_LIST_MAX);
    expect(earlierGridRows(EARLIER_LIST_MAX + 2, [])).toHaveLength(1);
  });
});
