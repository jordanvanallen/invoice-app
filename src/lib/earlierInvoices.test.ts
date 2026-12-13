import { describe, expect, test } from 'vitest';
import {
  earlierInvoiceAmounts,
  earlierInvoiceInRange,
  earlierInvoiceLimit,
  earlierInvoiceNumber,
  earlierInvoiceProblems,
  formatInvoiceNumberList,
  missingEarlierNumbers,
  sumEarlierInvoices,
} from './earlierInvoices';

describe('earlier invoice amounts', () => {
  test('works out tax and total in whole cents, rounding half up', () => {
    expect(earlierInvoiceAmounts(133000, 1300)).toEqual({ taxCents: 17290, totalCents: 150290 });
    // 13% of $0.50 is 6.5 cents, which rounds up to 7.
    expect(earlierInvoiceAmounts(50, 1300)).toEqual({ taxCents: 7, totalCents: 57 });
    expect(earlierInvoiceAmounts(133000, 0)).toEqual({ taxCents: 0, totalCents: 133000 });
  });

  test('numbers an earlier invoice the same way as an in-app invoice', () => {
    expect(earlierInvoiceNumber({ seq: 4, year: 2026 })).toBe('4-2026');
  });

  test('sums count, subtotal, tax, and total', () => {
    expect(sumEarlierInvoices([
      { subtotalCents: 1000, taxCents: 130, totalCents: 1130 },
      { subtotalCents: 500, taxCents: 65, totalCents: 565 },
    ])).toEqual({ count: 2, subtotalCents: 1500, taxCents: 195, totalCents: 1695 });
    expect(sumEarlierInvoices([])).toEqual({ count: 0, subtotalCents: 0, taxCents: 0, totalCents: 0 });
  });
});

describe('which numbers an earlier invoice may use', () => {
  test('stops one below the first invoice made in the app', () => {
    expect(earlierInvoiceLimit(10)).toBe(9);
    expect(earlierInvoiceLimit(1)).toBe(0);
    expect(earlierInvoiceLimit(null)).toBeNull();
  });

  test('accepts numbers below the first in-app invoice, with or without a date', () => {
    expect(earlierInvoiceProblems(2026, [
      { seq: 1, issueDate: '2026-01-23', subtotalCents: 133000 },
      { seq: 9, issueDate: '', subtotalCents: 0 },
    ], 10)).toEqual([]);
  });

  test('rejects the first in-app number and anything above it', () => {
    expect(earlierInvoiceProblems(2026, [
      { seq: 10, issueDate: '', subtotalCents: 100 },
      { seq: 11, issueDate: '', subtotalCents: 100 },
    ], 10)).toEqual([
      { seq: 10, field: 'seq', message: 'Invoice #10 is not before #10, the first 2026 invoice made in this app.' },
      { seq: 11, field: 'seq', message: 'Invoice #11 is not before #10, the first 2026 invoice made in this app.' },
    ]);
  });

  test('allows any positive number when the app has no invoice for that year', () => {
    expect(earlierInvoiceProblems(2025, [{ seq: 250, issueDate: '', subtotalCents: 100 }], null)).toEqual([]);
  });

  test('rejects repeated, non-positive, and fractional numbers', () => {
    const fields = earlierInvoiceProblems(2026, [
      { seq: 2, issueDate: '', subtotalCents: 100 },
      { seq: 2, issueDate: '', subtotalCents: 100 },
      { seq: 0, issueDate: '', subtotalCents: 100 },
      { seq: 1.5, issueDate: '', subtotalCents: 100 },
    ], 10);
    expect(fields.map((problem) => problem.message)).toEqual([
      'Invoice number 2 is entered twice.',
      'Invoice number must be a positive whole number.',
      'Invoice number must be a positive whole number.',
    ]);
  });

  test('rejects a date that is not real or not in the chosen year, and a missing amount', () => {
    expect(earlierInvoiceProblems(2026, [
      { seq: 1, issueDate: '2026-02-30', subtotalCents: 100 },
      { seq: 2, issueDate: '2025-12-31', subtotalCents: 100 },
      { seq: 3, issueDate: '', subtotalCents: -1 },
      { seq: 4, issueDate: '', subtotalCents: Number.NaN },
    ], 10)).toEqual([
      { seq: 1, field: 'issueDate', message: 'Choose a valid date for invoice #1.' },
      { seq: 2, field: 'issueDate', message: 'The date for invoice #2 must be in 2026.' },
      { seq: 3, field: 'subtotalCents', message: 'Enter an amount for invoice #3.' },
      { seq: 4, field: 'subtotalCents', message: 'Enter an amount for invoice #4.' },
    ]);
  });
});

describe('numbers still to enter', () => {
  test('lists every number below the first in-app invoice that has no earlier invoice', () => {
    expect(missingEarlierNumbers(10, [1, 2, 3, 4, 5, 6, 7])).toEqual([8, 9]);
    expect(missingEarlierNumbers(4, [])).toEqual([1, 2, 3]);
    // Too many to be a list of missing invoices: the person numbers invoices differently.
    expect(missingEarlierNumbers(2_026_001, [])).toEqual([]);
    expect(missingEarlierNumbers(1, [])).toEqual([]);
  });

  test('is empty when nothing bounds the list', () => {
    expect(missingEarlierNumbers(null, [3])).toEqual([]);
  });

  test('prints short runs singly and runs of three or more as a range', () => {
    expect(formatInvoiceNumberList([8, 9])).toBe('#8, #9');
    expect(formatInvoiceNumberList([9, 3, 5, 6, 7, 8, 12, 5])).toBe('#3, #5 to #9, #12');
    expect(formatInvoiceNumberList([])).toBe('');
  });
});

describe('earlier invoices and date ranges', () => {
  const dated = { year: 2026, issueDate: '2026-02-20' };
  const undated = { year: 2026, issueDate: '' };

  test('All time includes every earlier invoice', () => {
    expect(earlierInvoiceInRange(dated, null)).toBe(true);
    expect(earlierInvoiceInRange(undated, null)).toBe(true);
  });

  test('a dated earlier invoice follows its date', () => {
    expect(earlierInvoiceInRange(dated, { start: '2026-01-01', end: '2026-03-31' })).toBe(true);
    expect(earlierInvoiceInRange(dated, { start: '2026-04-01', end: '2026-06-30' })).toBe(false);
  });

  test('an undated earlier invoice counts only when the range covers its whole year', () => {
    const later = '2027-03-01';
    expect(earlierInvoiceInRange(undated, { start: '2026-01-01', end: '2026-12-31' }, later)).toBe(true);
    expect(earlierInvoiceInRange(undated, { start: '2025-06-01', end: '2027-01-31' }, later)).toBe(true);
    expect(earlierInvoiceInRange(undated, { start: '2026-01-01', end: '2026-03-31' }, later)).toBe(false);
    expect(earlierInvoiceInRange(undated, { start: '2026-01-02', end: '2026-12-31' }, later)).toBe(false);
  });

  test('while its year is still in progress, the year so far counts as the whole year', () => {
    const today = '2026-12-12';
    // "This year" in History is January 1 to today.
    expect(earlierInvoiceInRange(undated, { start: '2026-01-01', end: today }, today)).toBe(true);
    expect(earlierInvoiceInRange(undated, { start: '2026-01-01', end: '2026-12-31' }, today)).toBe(true);
    // "This quarter" and a range that stops before today are still only part of the year.
    expect(earlierInvoiceInRange(undated, { start: '2026-10-01', end: today }, today)).toBe(false);
    expect(earlierInvoiceInRange(undated, { start: '2026-01-01', end: '2026-12-11' }, today)).toBe(false);
    // Another year is unaffected by today's date.
    expect(earlierInvoiceInRange({ year: 2025, issueDate: '' }, { start: '2025-01-01', end: '2025-12-11' }, today)).toBe(false);
    expect(earlierInvoiceInRange({ year: 2027, issueDate: '' }, { start: '2027-01-01', end: '2027-12-31' }, today)).toBe(true);
  });
});
