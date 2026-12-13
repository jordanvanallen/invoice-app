import { buildExpenseBreakdown, type ExpenseBreakdownLevel } from '../expense/breakdown';
import type { ExpenseSummaryData } from '../expense/types';
import { buildExpenseSummaryReport } from '../report/expenseSummaryReport';
import type { ReportDoc } from '../report/reportDoc';
import { buildReportPdf } from './reportPdf';

export interface ExpenseSummaryInput extends ExpenseSummaryData {
  rangeLabel: string;
  preparedOn: string;
  businessName: string;
  /** How much detail to print; defaults to every expense. */
  level?: ExpenseBreakdownLevel;
}

/** The expense summary report for one frozen range result: what is previewed, saved, and printed. */
export function expenseSummaryReport(input: ExpenseSummaryInput): ReportDoc {
  return buildExpenseSummaryReport({
    rangeLabel: input.rangeLabel,
    preparedOn: input.preparedOn,
    businessName: input.businessName,
    reportCount: input.reports.length,
    breakdown: buildExpenseBreakdown(input.items),
    level: input.level ?? 'items',
  });
}

/** A pure expense-history summary definition built from one frozen range result. */
export function buildExpenseSummaryDoc(input: ExpenseSummaryInput): Record<string, unknown> {
  return buildReportPdf(expenseSummaryReport(input));
}
