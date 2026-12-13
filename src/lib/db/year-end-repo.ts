import type { Db } from './db';
import { firstTrackedSeq, listEarlierInvoicesForYear } from './earlier-invoice-repo';
import { expenseSummaryForRange } from './expense-repo';
import { rangeClientBreakdown } from './invoice-repo';
import { mileageRollupForRange } from './mileage-repo';
import { missingEarlierNumbers } from '../earlierInvoices';
import { buildExpenseBreakdown } from '../expense/breakdown';
import { calendarYearRange } from '../history/history';
import type { YearEndInput, YearEndInvoice } from '../report/yearEndReport';

/**
 * Years that have anything to report (invoices, earlier invoices, expense or
 * mileage reports), newest first. `currentYear` is always offered.
 */
export async function listYearEndYears(db: Db, currentYear: number): Promise<number[]> {
  const rows = await db.select<{ year: number }>(
    `SELECT CAST(substr(issue_date, 1, 4) AS INTEGER) AS year
       FROM invoices WHERE status = 'finalized' AND issue_date != ''
      UNION SELECT year FROM earlier_invoices
      UNION SELECT CAST(substr(report_date, 1, 4) AS INTEGER)
              FROM expense_reports WHERE status = 'finalized' AND report_date != ''
      UNION SELECT CAST(substr(report_date, 1, 4) AS INTEGER)
              FROM mileage_reports WHERE status = 'finalized' AND report_date != ''`,
  );
  const years = new Set(rows.map((row) => row.year).filter((year) => Number.isInteger(year) && year > 0));
  years.add(currentYear);
  return [...years].sort((a, b) => b - a);
}

/**
 * Everything the year-end report prints for one calendar year, read fresh:
 * finalized in-app invoices dated in the year, the year's earlier invoices,
 * income by client, and finalized expense and mileage reports dated in the year.
 */
export async function loadYearEndInput(
  db: Db,
  year: number,
  meta: { preparedOn: string; businessName: string },
): Promise<YearEndInput> {
  const range = calendarYearRange(year);
  const [tracked, earlier, firstSeq, clients, expenses, mileage] = await Promise.all([
    db.select<{
      seq: number; year: number; issue_date: string;
      subtotal_cents: number; tax_cents: number; total_cents: number;
    }>(
      `SELECT seq, year, issue_date, subtotal_cents, tax_cents, total_cents
         FROM invoices
        WHERE status = 'finalized' AND issue_date >= ? AND issue_date <= ?
        ORDER BY seq ASC`,
      [range.start, range.end],
    ),
    listEarlierInvoicesForYear(db, year),
    firstTrackedSeq(db, year),
    rangeClientBreakdown(db, range),
    expenseSummaryForRange(db, range),
    mileageRollupForRange(db, range),
  ]);
  const invoices: YearEndInvoice[] = [
    ...earlier.map((invoice) => ({
      seq: invoice.seq,
      year: invoice.year,
      issueDate: invoice.issueDate,
      subtotalCents: invoice.subtotalCents,
      taxCents: invoice.taxCents,
      totalCents: invoice.totalCents,
      earlier: true,
    })),
    ...tracked.map((invoice) => ({
      seq: invoice.seq,
      year: invoice.year,
      issueDate: invoice.issue_date,
      subtotalCents: invoice.subtotal_cents,
      taxCents: invoice.tax_cents,
      totalCents: invoice.total_cents,
      earlier: false,
    })),
  ];
  return {
    year,
    preparedOn: meta.preparedOn,
    businessName: meta.businessName,
    invoices,
    missingInvoiceSeqs: missingEarlierNumbers(firstSeq, earlier.map((invoice) => invoice.seq)),
    clients,
    expenses: buildExpenseBreakdown(expenses.items),
    expenseReportCount: expenses.reports.length,
    mileage,
  };
}
