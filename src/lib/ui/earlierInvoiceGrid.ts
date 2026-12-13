import {
  earlierInvoiceAmounts,
  EARLIER_LIST_MAX,
  earlierInvoiceLimit,
  earlierNumbersAreListed,
  earlierInvoiceProblems,
  type EarlierInvoice,
  type EarlierInvoiceEntry,
  type EarlierInvoiceProblem,
} from '../earlierInvoices';
import { formatCents, parseDollars } from '../money';
import type { BasisPoints, Cents } from '../types';

/** One editable line of the Earlier invoices grid: a number, an optional date, a typed amount. */
export interface EarlierGridRow {
  seq: number;
  issueDate: string;
  /** Raw typed text so the field never reformats mid-keystroke; '' means not entered. */
  amountText: string;
}

/**
 * The grid for one year. When the app already has an issued invoice for the
 * year, the rows are exactly the numbers before it (1 to first − 1), filled
 * from what is saved. Otherwise, or when that would be too many numbers to
 * list, it shows every number up to the highest one saved plus one blank row
 * for the next number.
 */
export function earlierGridRows(
  firstTrackedSeq: number | null,
  saved: readonly EarlierInvoice[],
): EarlierGridRow[] {
  const bySeq = new Map(saved.map((invoice) => [invoice.seq, invoice]));
  const limit = earlierInvoiceLimit(firstTrackedSeq);
  const seqs = new Set(saved.map((invoice) => invoice.seq));
  if (limit !== null && earlierNumbersAreListed(firstTrackedSeq)) {
    for (let seq = 1; seq <= limit; seq += 1) seqs.add(seq);
  } else {
    // Every number up to the highest one saved, so a number that was skipped
    // can still be filled in, then one blank row for the next number.
    const top = Math.max(0, ...seqs);
    if (top <= EARLIER_LIST_MAX) {
      for (let seq = 1; seq <= top; seq += 1) seqs.add(seq);
    }
    if (limit === null || top + 1 <= limit) seqs.add(top + 1);
  }
  return [...seqs].sort((a, b) => a - b).map((seq) => {
    const invoice = bySeq.get(seq);
    return {
      seq,
      issueDate: invoice?.issueDate ?? '',
      amountText: invoice ? formatCents(invoice.subtotalCents) : '',
    };
  });
}

/** The row to append when the user asks for another number in a year whose numbers are not listed. */
export function nextEarlierGridRow(rows: readonly EarlierGridRow[]): EarlierGridRow {
  return { seq: Math.max(0, ...rows.map((row) => row.seq)) + 1, issueDate: '', amountText: '' };
}

/** Whether "+ Add another invoice number" has a number left to offer. */
export function canAddEarlierGridRow(firstTrackedSeq: number | null, rows: readonly EarlierGridRow[]): boolean {
  if (earlierNumbersAreListed(firstTrackedSeq)) return false;
  const limit = earlierInvoiceLimit(firstTrackedSeq);
  return limit === null || nextEarlierGridRow(rows).seq <= limit;
}

/** Typed dollars as cents; `null` when blank, `'invalid'` when it is not a dollar amount. */
export function earlierGridAmount(text: string): Cents | null | 'invalid' {
  if (!text.trim()) return null;
  try { return parseDollars(text); } catch { return 'invalid'; }
}

/**
 * What a row shows for tax and total. An amount equal to the saved one keeps its
 * saved tax (the same rule `saveEarlierInvoices` applies); anything else is
 * worked out at the current rate. `null` when there is no valid amount.
 */
export function earlierGridRowAmounts(
  row: EarlierGridRow,
  saved: EarlierInvoice | undefined,
  taxRateBp: BasisPoints,
): { subtotalCents: Cents; taxCents: Cents; totalCents: Cents } | null {
  const subtotalCents = earlierGridAmount(row.amountText);
  if (subtotalCents === null || subtotalCents === 'invalid') return null;
  if (saved && saved.subtotalCents === subtotalCents) {
    return { subtotalCents, taxCents: saved.taxCents, totalCents: saved.totalCents };
  }
  return { subtotalCents, ...earlierInvoiceAmounts(subtotalCents, taxRateBp) };
}

/**
 * The entries to save (rows with an amount) and everything that blocks saving.
 * A row with no amount is simply not an invoice yet, unless it has a date, which
 * shows the user meant to enter it.
 */
export function earlierGridEntries(
  year: number,
  rows: readonly EarlierGridRow[],
  firstTrackedSeq: number | null,
): { entries: EarlierInvoiceEntry[]; problems: EarlierInvoiceProblem[] } {
  const entries: EarlierInvoiceEntry[] = [];
  const problems: EarlierInvoiceProblem[] = [];
  for (const row of rows) {
    const amount = earlierGridAmount(row.amountText);
    if (amount === 'invalid') {
      problems.push({
        seq: row.seq,
        field: 'subtotalCents',
        message: `Enter the amount for invoice #${row.seq} as dollars and cents, like 1330.00.`,
      });
    } else if (amount === null) {
      if (row.issueDate !== '') {
        problems.push({
          seq: row.seq,
          field: 'subtotalCents',
          message: `Enter an amount for invoice #${row.seq}, or clear its date.`,
        });
      }
    } else {
      entries.push({ seq: row.seq, issueDate: row.issueDate, subtotalCents: amount });
    }
  }
  return { entries, problems: [...problems, ...earlierInvoiceProblems(year, entries, firstTrackedSeq)] };
}
