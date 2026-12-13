import { describe, expect, test } from 'vitest';
import { buildExpenseBreakdown } from '../expense/breakdown';
import type { ExpenseSummaryItemRow } from '../expense/types';
import { buildReportPdf } from '../pdf/reportPdf';
import { assertReportDoc, type ReportDoc, type ReportTable } from './reportDoc';
import {
  YEAR_END_FULL_DETAIL,
  YEAR_END_SUMMARY_ONLY,
  buildYearEndReport,
  signedDollars,
  yearEndTotals,
  type YearEndInput,
  type YearEndInvoice,
} from './yearEndReport';

const invoice = (seq: number, subtotalCents: number, over: Partial<YearEndInvoice> = {}): YearEndInvoice => {
  const taxCents = Math.round(subtotalCents * 0.13);
  return {
    seq, year: 2026, issueDate: '2026-06-12', subtotalCents, taxCents,
    totalCents: subtotalCents + taxCents, earlier: false, ...over,
  };
};

let nextId = 0;
const expense = (over: Partial<ExpenseSummaryItemRow>): ExpenseSummaryItemRow => {
  nextId += 1;
  return {
    reportId: 1, reportNumber: '1-2026', reportDate: '2026-07-15', itemId: nextId, itemDate: '2026-07-02',
    position: 0, category: 'vehicle', section: 'vehicle', sectionLocked: true,
    typeId: null, typeName: '', description: 'Expense', amountCents: 1_000, ...over,
  };
};

export const yearEndInput: YearEndInput = {
  year: 2026,
  preparedOn: '2026-12-12',
  businessName: 'North Star Inspections',
  invoices: [
    invoice(11, 163_400),
    invoice(1, 133_000, { earlier: true, issueDate: '2026-01-23' }),
    invoice(2, 121_600, { earlier: true, issueDate: '' }),
    invoice(10, 148_200, { issueDate: '2026-05-29' }),
  ],
  missingInvoiceSeqs: [3, 4, 5, 6, 7, 8, 9],
  clients: [
    { clientName: 'Northside Auto Auction', count: 60, subtotalCents: 228_000 },
    { clientName: '', count: 22, subtotalCents: 83_600 },
  ],
  expenses: buildExpenseBreakdown([
    expense({ typeId: 2, typeName: 'Tires', description: 'Four winter tires', amountCents: 116_400, itemDate: '2026-10-28', reportNumber: '5-2026' }),
    expense({ typeId: 1, typeName: 'Fuel', description: 'Fuel fill-up', amountCents: 8_412 }),
    expense({ description: 'Car wash', amountCents: 2_200 }),
    expense({ category: 'general', section: 'general', typeId: 7, typeName: 'Computer & equipment', description: 'Laptop computer', amountCents: 134_999 }),
  ]),
  expenseReportCount: 2,
  mileage: { reportCount: 6, totalKm: 14_820 },
};

/** Every table row of a report as "a | b | c", in page order. */
function lines(doc: ReportDoc): string[] {
  return doc.pages.flatMap((page) => page.blocks.flatMap((block) => (
    block.type === 'table'
      ? block.rows.map((entry) => entry.cells.map((cell) => cell.text).join(' | '))
      : [block.text]
  )));
}

describe('year-end totals', () => {
  test('adds in-app and earlier invoices and subtracts expenses in whole cents', () => {
    expect(yearEndTotals(yearEndInput)).toEqual({
      invoiceCount: 4,
      earlierCount: 2,
      incomeBeforeTaxCents: 566_200,
      earlierIncomeBeforeTaxCents: 254_600,
      taxCents: 73_606,
      billedCents: 639_806,
      expenseCents: 262_011,
      incomeLessExpensesCents: 304_189,
    });
  });

  test('shows a loss with a leading minus sign', () => {
    expect(signedDollars(-1_250)).toBe('−$12.50');
    expect(signedDollars(1_250)).toBe('$12.50');
    expect(signedDollars(0)).toBe('$0.00');
  });
});

describe('year-end report', () => {
  test('the first sheet totals income, expenses by section and type, and the bottom line', () => {
    const doc = buildYearEndReport(yearEndInput, YEAR_END_SUMMARY_ONLY);

    expect(doc.pages.map((page) => page.title)).toEqual(['Year-End Summary 2026']);
    expect(doc.rangeLabel).toBe('Calendar year 2026');
    expect(doc.byline).toBe('North Star Inspections · prepared 2026-12-12');
    expect(lines(doc)).toEqual([
      'Income',
      'Invoices issued | 4',
      'Income before tax | $5662.00',
      'HST collected | $736.06',
      'Total billed (incl. HST) | $6398.06',
      'Includes 2 earlier invoices entered as totals ($2546.00 before tax). '
        + 'Not recorded in this report: 2026 invoice numbers #3 to #9.',
      'Expenses',
      'Vehicle expenses | $1270.12',
      'Fuel | $84.12',
      'Tires | $1164.00',
      'Other | $22.00',
      'General/Admin expenses | $1349.99',
      'Computer & equipment | $1349.99',
      'Total expenses | $2620.11',
      'Income before tax | $5662.00',
      'Less total expenses | −$2620.11',
      'Income less expenses | $3041.89',
    ]);
    const bottomLine = doc.pages[0].blocks.at(-1) as ReportTable;
    expect(bottomLine.boxed).toBe(true);
  });

  test('full detail lists every invoice in number order, income by client, and every expense', () => {
    const doc = buildYearEndReport(yearEndInput, YEAR_END_FULL_DETAIL);
    const text = lines(doc);

    expect(doc.pages.map((page) => page.title)).toEqual(['Year-End Summary 2026', 'Invoices', 'Expense detail']);
    expect(text).toContain('Kilometres logged (6 mileage reports) | 14,820 km');
    expect(text.slice(text.indexOf('Every invoice'), text.indexOf('Income by client'))).toEqual([
      'Every invoice',
      '1-2026 † | Jan 23, 2026 | $1330.00 | $172.90 | $1502.90',
      '2-2026 † | — | $1216.00 | $158.08 | $1374.08',
      '10-2026 | May 29, 2026 | $1482.00 | $192.66 | $1674.66',
      '11-2026 | Jun 12, 2026 | $1634.00 | $212.42 | $1846.42',
      '4 invoices | $5662.00 | $736.06 | $6398.06',
      '† Earlier invoice, entered as a total. The original invoice was made outside this app.',
    ]);
    // Clients plus the earlier invoices account for all the income before tax.
    expect(text.slice(text.indexOf('Income by client'), text.indexOf('Vehicle expenses', text.indexOf('Income by client')))).toEqual([
      'Income by client',
      'Northside Auto Auction | 60 | $2280.00',
      '(no client) | 22 | $836.00',
      'Earlier invoices (no client detail) | — | $2546.00',
      'Income before tax | $5662.00',
    ]);
    expect(text).toEqual(expect.arrayContaining([
      'Tires | $1164.00',
      'Oct 28, 2026 | Four winter tires | 5-2026 | $1164.00',
      'Vehicle expenses total | $1270.12',
      'Jul 2, 2026 | Laptop computer | 1-2026 | $1349.99',
      'General/Admin expenses total | $1349.99',
    ]));
  });

  test('each optional part can be left out on its own', () => {
    const titles = (options: Partial<typeof YEAR_END_FULL_DETAIL>) => (
      buildYearEndReport(yearEndInput, { ...YEAR_END_SUMMARY_ONLY, ...options }).pages.map((page) => page.title)
    );
    expect(titles({ invoiceList: true })).toEqual(['Year-End Summary 2026', 'Invoices']);
    expect(titles({ clientBreakdown: true })).toEqual(['Year-End Summary 2026', 'Invoices']);
    expect(titles({ expenseItems: true })).toEqual(['Year-End Summary 2026', 'Expense detail']);

    const clientsOnly = lines(buildYearEndReport(yearEndInput, { ...YEAR_END_SUMMARY_ONLY, clientBreakdown: true }));
    expect(clientsOnly).toContain('Income by client');
    expect(clientsOnly).not.toContain('Every invoice');
    expect(lines(buildYearEndReport(yearEndInput, YEAR_END_SUMMARY_ONLY)).join('\n')).not.toContain('Kilometres');
  });

  test('an empty year still prints a complete first sheet and nothing else', () => {
    const doc = buildYearEndReport({
      ...yearEndInput,
      invoices: [],
      missingInvoiceSeqs: [],
      clients: [],
      expenses: buildExpenseBreakdown([]),
      expenseReportCount: 0,
      mileage: { reportCount: 0, totalKm: 0 },
    }, YEAR_END_FULL_DETAIL);

    expect(doc.pages).toHaveLength(1);
    expect(lines(doc)).toEqual([
      'Income',
      'Invoices issued | 0',
      'Income before tax | $0.00',
      'HST collected | $0.00',
      'Total billed (incl. HST) | $0.00',
      'Expenses',
      'Vehicle expenses | $0.00',
      'General/Admin expenses | $0.00',
      'Total expenses | $0.00',
      'Income before tax | $0.00',
      'Less total expenses | $0.00',
      'Income less expenses | $0.00',
    ]);
  });

  test('says which numbers are not recorded even when no earlier invoice is entered', () => {
    const text = lines(buildYearEndReport({
      ...yearEndInput,
      invoices: yearEndInput.invoices.filter((entry) => !entry.earlier),
      missingInvoiceSeqs: [1],
    }, YEAR_END_SUMMARY_ONLY));
    expect(text).toContain('Not recorded in this report: 2026 invoice number #1.');
  });

  test('every table row lines up with its columns, and the PDF definition builds', () => {
    const doc = buildYearEndReport(yearEndInput, YEAR_END_FULL_DETAIL);
    expect(() => assertReportDoc(doc)).not.toThrow();

    const pdf = buildReportPdf(doc) as { content: Array<{ text?: string; pageBreak?: string }> };
    const titles = pdf.content.filter((node) => node.text && ['Year-End Summary 2026', 'Invoices', 'Expense detail'].includes(node.text));
    expect(titles.map((node) => node.pageBreak)).toEqual([undefined, 'before', 'before']);
  });

  test('a misaligned row is refused instead of misprinting figures', () => {
    const doc = buildYearEndReport(yearEndInput, YEAR_END_SUMMARY_ONLY);
    (doc.pages[0].blocks[1] as ReportTable).rows[0].cells.pop();
    expect(() => buildReportPdf(doc)).toThrow(/does not match its table's columns/);
  });
});
