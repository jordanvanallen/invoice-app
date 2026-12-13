import type {
  ExpenseBreakdown,
  ExpenseBreakdownLevel,
  ExpenseBreakdownSection,
} from '../expense/breakdown';
import { formatDollars } from '../money';
import { formatIsoDate } from '../validation';
import {
  amountCell,
  cell,
  figuresTable,
  row,
  type ReportBlock,
  type ReportDoc,
  type ReportRow,
  type ReportTable,
} from './reportDoc';

export interface ExpenseSummaryReportInput {
  rangeLabel: string;
  preparedOn: string;
  businessName: string;
  /** Finalized expense reports the breakdown was built from. */
  reportCount: number;
  breakdown: ExpenseBreakdown;
  level: ExpenseBreakdownLevel;
}

const UNSORTED_NOTE = 'Older expenses, not sorted yet: these are on reports saved before the Vehicle '
  + 'and General/Admin sections existed and have not been given a type.';

/** Section lines with each type indented beneath, closed by the total: the "by type" table. */
export function expenseTypeRows(breakdown: ExpenseBreakdown): ReportRow[] {
  return [
    ...breakdown.sections.flatMap((section) => [
      row('group', cell(section.label), amountCell(formatDollars(section.totalCents))),
      // Unsorted expenses have no types to list: the section line is the whole story.
      ...(section.key === 'unsorted' ? [] : section.groups).map((group) => (
        row('indent', cell(group.label), amountCell(formatDollars(group.totalCents)))
      )),
    ]),
    row('total', cell('Total expenses'), amountCell(formatDollars(breakdown.totalCents))),
  ];
}

function sectionDetailTable(section: ExpenseBreakdownSection): ReportTable {
  return {
    type: 'table',
    columns: [
      { header: 'Date', width: 'fit' },
      { header: 'Description', width: 'fill' },
      { header: 'Report #', width: 'fit' },
      { header: 'Amount', width: 'fit', align: 'right' },
    ],
    showHeader: true,
    rows: [
      ...section.groups.flatMap((group) => [
        ...(section.key === 'unsorted'
          ? []
          : [row('group', { text: group.label, colSpan: 3 }, amountCell(formatDollars(group.totalCents)))]),
        ...group.items.map((item) => row(
          'normal',
          cell(item.date ? formatIsoDate(item.date) : '—'),
          cell(item.description),
          cell(item.reportNumber),
          amountCell(formatDollars(item.amountCents)),
        )),
      ]),
      row('subtotal', { text: `${section.label} total`, colSpan: 3 }, amountCell(formatDollars(section.totalCents))),
    ],
  };
}

/** Every expense, one table per section that has any, grouped by type with subtotals. */
export function expenseDetailBlocks(breakdown: ExpenseBreakdown): ReportBlock[] {
  return breakdown.sections
    .filter((section) => section.itemCount > 0)
    .flatMap((section): ReportBlock[] => [
      { type: 'heading', text: section.label },
      sectionDetailTable(section),
    ]);
}

export function hasUnsortedExpenses(breakdown: ExpenseBreakdown): boolean {
  return breakdown.sections.some((section) => section.key === 'unsorted');
}

export const unsortedExpensesNote = (): ReportBlock => ({ type: 'note', text: UNSORTED_NOTE });

/** The expense summary for a date range at one of three levels of detail. Pure. */
export function buildExpenseSummaryReport(input: ExpenseSummaryReportInput): ReportDoc {
  const { breakdown, level } = input;
  const blocks: ReportBlock[] = [
    figuresTable([
      row('normal', cell('Reports'), amountCell(String(input.reportCount))),
      ...breakdown.sections.map((section) => (
        row('normal', cell(section.label), amountCell(formatDollars(section.totalCents)))
      )),
      row('total', cell('Total expenses'), amountCell(formatDollars(breakdown.totalCents))),
    ]),
  ];
  if (level !== 'sections') {
    blocks.push({ type: 'heading', text: 'By type' }, figuresTable(expenseTypeRows(breakdown)));
  }
  if (hasUnsortedExpenses(breakdown)) blocks.push(unsortedExpensesNote());
  if (level === 'items') blocks.push(...expenseDetailBlocks(breakdown));
  return {
    byline: `${input.businessName} · prepared ${input.preparedOn}`,
    rangeLabel: input.rangeLabel,
    pages: [{ title: 'Expense Summary', blocks }],
  };
}
