import type { Db, DbStatement } from './db';
import { executeStatementsAtomically } from './db';
import {
  earlierInvoiceAmounts,
  earlierInvoiceProblems,
  type EarlierInvoice,
  type EarlierInvoiceEntry,
} from '../earlierInvoices';
import type { BasisPoints } from '../types';

interface EarlierInvoiceRow {
  id: number;
  year: number;
  seq: number;
  issue_date: string;
  subtotal_cents: number;
  tax_rate_bp: number;
  tax_cents: number;
  total_cents: number;
}

const COLUMNS = 'id, year, seq, issue_date, subtotal_cents, tax_rate_bp, tax_cents, total_cents';

function toEarlierInvoice(row: EarlierInvoiceRow): EarlierInvoice {
  return {
    id: row.id,
    year: row.year,
    seq: row.seq,
    issueDate: row.issue_date,
    subtotalCents: row.subtotal_cents,
    taxRateBp: row.tax_rate_bp,
    taxCents: row.tax_cents,
    totalCents: row.total_cents,
  };
}

/** Every earlier invoice: newest year first, then invoice number ascending. */
export async function listEarlierInvoices(db: Db): Promise<EarlierInvoice[]> {
  const rows = await db.select<EarlierInvoiceRow>(
    `SELECT ${COLUMNS} FROM earlier_invoices ORDER BY year DESC, seq ASC`,
  );
  return rows.map(toEarlierInvoice);
}

export async function listEarlierInvoicesForYear(db: Db, year: number): Promise<EarlierInvoice[]> {
  const rows = await db.select<EarlierInvoiceRow>(
    `SELECT ${COLUMNS} FROM earlier_invoices WHERE year = ? ORDER BY seq ASC`,
    [year],
  );
  return rows.map(toEarlierInvoice);
}

/**
 * The lowest number of an invoice issued from the app for a year (locked, or
 * locked and later cancelled), or null when there is none. This is where
 * earlier invoices stop.
 *
 * A draft does not count. Its number is only a suggestion until it is locked:
 * a new install always has a blank draft suggesting #1, which would otherwise
 * leave no room for any earlier invoice. Locking is what enforces the order,
 * by refusing a number at or below an earlier invoice's.
 */
export async function firstTrackedSeq(db: Db, year: number): Promise<number | null> {
  const [row] = await db.select<{ min_seq: number | null }>(
    `SELECT MIN(seq) AS min_seq FROM invoices
      WHERE year = ? AND seq IS NOT NULL AND status IN ('finalized', 'void')`,
    [year],
  );
  return row?.min_seq ?? null;
}

function isAffectedRowConflict(error: unknown): boolean {
  const message = error instanceof Error ? error.message : typeof error === 'string' ? error : '';
  return /^Expected 1 row\(s\) affected; affected 0\.$/i.test(message);
}

/**
 * Replace a year's earlier invoices with `entries`, atomically. An entry whose
 * amount is unchanged keeps the tax it was saved with; a new or changed amount
 * is taxed at `taxRateBp`. With `retaxAll`, every entry is taxed at `taxRateBp`,
 * which is how tax saved at an old rate is brought up to date. Every number must
 * be below the year's first issued in-app invoice, which is checked first and
 * enforced again inside each INSERT.
 */
export async function saveEarlierInvoices(
  db: Db,
  year: number,
  entries: readonly EarlierInvoiceEntry[],
  taxRateBp: BasisPoints,
  options: { retaxAll?: boolean } = {},
): Promise<EarlierInvoice[]> {
  if (!Number.isInteger(year) || year < 1000 || year > 9999) {
    throw new Error('Choose a four-digit year for earlier invoices.');
  }
  const [problem] = earlierInvoiceProblems(year, entries, await firstTrackedSeq(db, year));
  if (problem) throw new Error(problem.message);

  const existing = new Map(
    (await listEarlierInvoicesForYear(db, year)).map((invoice) => [invoice.seq, invoice]),
  );
  const statements: DbStatement[] = [
    { sql: 'DELETE FROM earlier_invoices WHERE year = ?', params: [year] },
    ...[...entries].sort((a, b) => a.seq - b.seq).map((entry) => {
      const saved = options.retaxAll ? undefined : existing.get(entry.seq);
      const { taxRateBp: rate, taxCents, totalCents } = saved?.subtotalCents === entry.subtotalCents
        ? saved
        : { taxRateBp, ...earlierInvoiceAmounts(entry.subtotalCents, taxRateBp) };
      return {
        sql: `INSERT INTO earlier_invoices
                (year, seq, issue_date, subtotal_cents, tax_rate_bp, tax_cents, total_cents)
              SELECT ?, ?, ?, ?, ?, ?, ?
               WHERE NOT EXISTS (
                 SELECT 1 FROM invoices
                  WHERE year = ? AND seq IS NOT NULL AND seq <= ? AND status IN ('finalized', 'void'))`,
        params: [
          year, entry.seq, entry.issueDate, entry.subtotalCents, rate, taxCents, totalCents,
          year, entry.seq,
        ],
        expectedRowsAffected: 1,
      };
    }),
  ];
  try {
    await executeStatementsAtomically(db, statements);
  } catch (error) {
    if (!isAffectedRowConflict(error)) throw error;
    throw new Error(
      `An invoice made in this app now uses one of these ${year} numbers. Reopen Earlier invoices and try again.`,
    );
  }
  return listEarlierInvoicesForYear(db, year);
}
