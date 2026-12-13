import { formatInvoiceNumber } from './numbering';
import { applyTax } from './totals';
import { isValidIsoDate } from './validation';
import type { BasisPoints, Cents } from './types';
import type { ClosedDateRange } from './history/history';

/**
 * An invoice that existed before the business started using this app. It is
 * recorded as totals only (no rows, no PDF) so year-end figures are complete.
 */
export interface EarlierInvoice {
  id: number;
  year: number;
  seq: number;
  /** ISO date, or '' when the user did not give one. */
  issueDate: string;
  subtotalCents: Cents;
  /** Rate the tax was worked out at when the amount was entered. */
  taxRateBp: BasisPoints;
  taxCents: Cents;
  totalCents: Cents;
}

/** What the user types for one earlier invoice. Tax and total are derived. */
export interface EarlierInvoiceEntry {
  seq: number;
  issueDate: string;
  subtotalCents: Cents;
}

export type EarlierInvoiceField = 'seq' | 'issueDate' | 'subtotalCents';

export interface EarlierInvoiceProblem {
  seq: number;
  field: EarlierInvoiceField;
  message: string;
}

export function earlierInvoiceNumber(invoice: { seq: number; year: number }): string {
  return formatInvoiceNumber(invoice.seq, invoice.year);
}

/** Tax and total for an amount before tax, in exact integer cents. */
export function earlierInvoiceAmounts(
  subtotalCents: Cents,
  taxRateBp: BasisPoints,
): { taxCents: Cents; totalCents: Cents } {
  const taxCents = applyTax(subtotalCents, taxRateBp);
  return { taxCents, totalCents: subtotalCents + taxCents };
}

/**
 * The highest number an earlier invoice may use in a year: one below the first
 * invoice made in the app. `null` means the app has no invoice for that year yet,
 * so there is no upper limit.
 */
export function earlierInvoiceLimit(firstTrackedSeq: number | null): number | null {
  return firstTrackedSeq === null ? null : firstTrackedSeq - 1;
}

/**
 * The most numbers the app lists one by one. A first in-app number far above
 * this (someone numbering invoices 2026001, say) does not mean a million
 * earlier invoices are missing, and listing them would freeze the screen.
 */
export const EARLIER_LIST_MAX = 500;

/** Whether the numbers before the first in-app invoice are few enough to list one by one. */
export function earlierNumbersAreListed(firstTrackedSeq: number | null): boolean {
  const limit = earlierInvoiceLimit(firstTrackedSeq);
  return limit !== null && limit <= EARLIER_LIST_MAX;
}

/** Everything that stops a year's earlier invoices from being saved, in entry order. */
export function earlierInvoiceProblems(
  year: number,
  entries: readonly EarlierInvoiceEntry[],
  firstTrackedSeq: number | null,
): EarlierInvoiceProblem[] {
  const problems: EarlierInvoiceProblem[] = [];
  const limit = earlierInvoiceLimit(firstTrackedSeq);
  const seen = new Set<number>();
  for (const entry of entries) {
    const { seq } = entry;
    if (!Number.isInteger(seq) || seq <= 0) {
      problems.push({ seq, field: 'seq', message: 'Invoice number must be a positive whole number.' });
    } else if (seen.has(seq)) {
      problems.push({ seq, field: 'seq', message: `Invoice number ${seq} is entered twice.` });
    } else if (limit !== null && seq > limit) {
      problems.push({
        seq,
        field: 'seq',
        message: `Invoice #${seq} is not before #${firstTrackedSeq}, the first ${year} invoice made in this app.`,
      });
    }
    seen.add(seq);
    if (entry.issueDate !== '') {
      if (!isValidIsoDate(entry.issueDate)) {
        problems.push({ seq, field: 'issueDate', message: `Choose a valid date for invoice #${seq}.` });
      } else if (Number(entry.issueDate.slice(0, 4)) !== year) {
        problems.push({ seq, field: 'issueDate', message: `The date for invoice #${seq} must be in ${year}.` });
      }
    }
    if (!Number.isSafeInteger(entry.subtotalCents) || entry.subtotalCents < 0) {
      problems.push({ seq, field: 'subtotalCents', message: `Enter an amount for invoice #${seq}.` });
    }
  }
  return problems;
}

/**
 * Invoice numbers that should have an earlier invoice and do not yet.
 *
 * When the year's first in-app invoice is known and close enough for its
 * earlier numbers to be listed, that is every number below it. Otherwise
 * nothing says where the earlier invoices stop, so it is only the numbers
 * skipped below the highest one entered. Empty when there would be more than
 * EARLIER_LIST_MAX of them: a gap that size is a numbering scheme (2026001),
 * not hundreds of forgotten invoices.
 */
export function missingEarlierNumbers(
  firstTrackedSeq: number | null,
  enteredSeqs: readonly number[],
): number[] {
  const limit = earlierInvoiceLimit(firstTrackedSeq);
  const entered = new Set(enteredSeqs.filter((seq) => Number.isInteger(seq) && seq > 0));
  const top = limit !== null && earlierNumbersAreListed(firstTrackedSeq) ? limit : Math.max(0, ...entered);
  let enteredBelowTop = 0;
  for (const seq of entered) if (seq <= top) enteredBelowTop += 1;
  if (top - enteredBelowTop > EARLIER_LIST_MAX) return [];
  const missing: number[] = [];
  for (let seq = 1; seq <= top; seq += 1) {
    if (!entered.has(seq)) missing.push(seq);
  }
  return missing;
}

/** "#3, #5 to #9, #12": invoice numbers with runs of three or more collapsed. */
export function formatInvoiceNumberList(seqs: readonly number[]): string {
  const sorted = [...new Set(seqs)].sort((a, b) => a - b);
  const parts: string[] = [];
  for (let start = 0; start < sorted.length;) {
    let end = start;
    while (end + 1 < sorted.length && sorted[end + 1] === sorted[end] + 1) end += 1;
    if (end - start >= 2) parts.push(`#${sorted[start]} to #${sorted[end]}`);
    else for (let index = start; index <= end; index += 1) parts.push(`#${sorted[index]}`);
    start = end + 1;
  }
  return parts.join(', ');
}

/**
 * Whether an earlier invoice belongs to a date range. One without a date is
 * only known to belong to its year, so it counts for All time and for ranges
 * that cover that whole calendar year (the History preset "This year" is one),
 * never for part of a year: a quarter's tax summary must not pick up income
 * that may belong to another quarter.
 */
export function earlierInvoiceInRange(
  invoice: Pick<EarlierInvoice, 'year' | 'issueDate'>,
  range: ClosedDateRange | null,
): boolean {
  if (range === null) return true;
  if (invoice.issueDate !== '') {
    return invoice.issueDate >= range.start && invoice.issueDate <= range.end;
  }
  return range.start <= `${invoice.year}-01-01` && range.end >= `${invoice.year}-12-31`;
}

export interface EarlierInvoiceTotals {
  count: number;
  subtotalCents: Cents;
  taxCents: Cents;
  totalCents: Cents;
}

/** Count and money totals of a set of earlier invoices. */
export function sumEarlierInvoices(
  invoices: readonly Pick<EarlierInvoice, 'subtotalCents' | 'taxCents' | 'totalCents'>[],
): EarlierInvoiceTotals {
  return invoices.reduce<EarlierInvoiceTotals>(
    (sum, invoice) => ({
      count: sum.count + 1,
      subtotalCents: sum.subtotalCents + invoice.subtotalCents,
      taxCents: sum.taxCents + invoice.taxCents,
      totalCents: sum.totalCents + invoice.totalCents,
    }),
    { count: 0, subtotalCents: 0, taxCents: 0, totalCents: 0 },
  );
}
