import type { ClientBreakdownRow } from '../db/invoice-repo';
import { formatInvoiceNumberList } from '../earlierInvoices';
import type { ExpenseBreakdown } from '../expense/breakdown';
import { formatDollars } from '../money';
import { formatInvoiceNumber } from '../numbering';
import type { Cents } from '../types';
import { formatIsoDate } from '../validation';
import {
  expenseDetailBlocks,
  expenseTypeRows,
  hasUnsortedExpenses,
  unsortedExpensesNote,
} from './expenseSummaryReport';
import {
  amountCell,
  cell,
  figuresTable,
  row,
  type ReportBlock,
  type ReportDoc,
  type ReportPage,
} from './reportDoc';

export interface YearEndInvoice {
  seq: number;
  year: number;
  /** ISO date; may be '' for an earlier invoice entered without one. */
  issueDate: string;
  subtotalCents: Cents;
  taxCents: Cents;
  totalCents: Cents;
  /** True for an invoice that predates the app and was entered as totals. */
  earlier: boolean;
}

export interface YearEndInput {
  year: number;
  preparedOn: string;
  businessName: string;
  /** Finalized in-app invoices and earlier invoices for the year, in any order. */
  invoices: YearEndInvoice[];
  /** Numbers below the first in-app invoice that are not recorded at all. */
  missingInvoiceSeqs: number[];
  /** Pre-tax income per client from in-app invoices (earlier invoices have no client). */
  clients: ClientBreakdownRow[];
  expenses: ExpenseBreakdown;
  expenseReportCount: number;
  mileage: { reportCount: number; totalKm: number };
}

/** Which optional parts the report includes. The first-page summary is always there. */
export interface YearEndOptions {
  invoiceList: boolean;
  clientBreakdown: boolean;
  expenseItems: boolean;
  mileage: boolean;
}

export const YEAR_END_FULL_DETAIL: Readonly<YearEndOptions> = Object.freeze({
  invoiceList: true, clientBreakdown: true, expenseItems: true, mileage: true,
});

export const YEAR_END_SUMMARY_ONLY: Readonly<YearEndOptions> = Object.freeze({
  invoiceList: false, clientBreakdown: false, expenseItems: false, mileage: false,
});

export interface YearEndTotals {
  invoiceCount: number;
  earlierCount: number;
  incomeBeforeTaxCents: Cents;
  earlierIncomeBeforeTaxCents: Cents;
  taxCents: Cents;
  billedCents: Cents;
  expenseCents: Cents;
  /** Income before tax minus expenses; negative when expenses are larger. */
  incomeLessExpensesCents: Cents;
}

export function yearEndTotals(input: Pick<YearEndInput, 'invoices' | 'expenses'>): YearEndTotals {
  const earlier = input.invoices.filter((invoice) => invoice.earlier);
  const sum = (invoices: YearEndInvoice[], pick: (invoice: YearEndInvoice) => Cents) =>
    invoices.reduce((total, invoice) => total + pick(invoice), 0);
  const incomeBeforeTaxCents = sum(input.invoices, (invoice) => invoice.subtotalCents);
  return {
    invoiceCount: input.invoices.length,
    earlierCount: earlier.length,
    incomeBeforeTaxCents,
    earlierIncomeBeforeTaxCents: sum(earlier, (invoice) => invoice.subtotalCents),
    taxCents: sum(input.invoices, (invoice) => invoice.taxCents),
    billedCents: sum(input.invoices, (invoice) => invoice.totalCents),
    expenseCents: input.expenses.totalCents,
    incomeLessExpensesCents: incomeBeforeTaxCents - input.expenses.totalCents,
  };
}

/** Dollars with a leading minus sign for a negative amount ("−$12.50"). */
export function signedDollars(cents: Cents): string {
  return cents < 0 ? `−${formatDollars(-cents)}` : formatDollars(cents);
}

const plural = (count: number, noun: string) => `${count} ${count === 1 ? noun : `${noun}s`}`;

/** What the report says about invoices that are entered as totals or not recorded, or ''. */
export function yearEndInvoiceNote(input: YearEndInput, totals: YearEndTotals): string {
  const parts: string[] = [];
  if (totals.earlierCount > 0) {
    parts.push(
      `Includes ${plural(totals.earlierCount, 'earlier invoice')} entered as totals `
      + `(${formatDollars(totals.earlierIncomeBeforeTaxCents)} before tax).`,
    );
  }
  if (input.missingInvoiceSeqs.length > 0) {
    parts.push(
      `Not recorded in this report: ${input.year} invoice ${
        input.missingInvoiceSeqs.length === 1 ? 'number' : 'numbers'
      } ${formatInvoiceNumberList(input.missingInvoiceSeqs)}.`,
    );
  }
  return parts.join(' ');
}

function summaryPage(input: YearEndInput, options: YearEndOptions, totals: YearEndTotals): ReportPage {
  const blocks: ReportBlock[] = [
    { type: 'heading', text: 'Income' },
    figuresTable([
      row('normal', cell('Invoices issued'), amountCell(String(totals.invoiceCount))),
      row('normal', cell('Income before tax'), amountCell(formatDollars(totals.incomeBeforeTaxCents))),
      row('normal', cell('HST collected'), amountCell(formatDollars(totals.taxCents))),
      row('total', cell('Total billed (incl. HST)'), amountCell(formatDollars(totals.billedCents))),
    ]),
  ];
  const invoiceNote = yearEndInvoiceNote(input, totals);
  if (invoiceNote) blocks.push({ type: 'note', text: invoiceNote });

  blocks.push(
    { type: 'heading', text: 'Expenses' },
    figuresTable(expenseTypeRows(input.expenses)),
  );
  if (hasUnsortedExpenses(input.expenses)) blocks.push(unsortedExpensesNote());

  if (options.mileage && input.mileage.reportCount > 0) {
    blocks.push(
      { type: 'heading', text: 'Vehicle use' },
      figuresTable([row(
        'normal',
        cell(`Kilometres logged (${plural(input.mileage.reportCount, 'mileage report')})`),
        amountCell(`${input.mileage.totalKm.toLocaleString('en-CA')} km`),
      )]),
    );
  }

  blocks.push(figuresTable([
    row('normal', cell('Income before tax'), amountCell(formatDollars(totals.incomeBeforeTaxCents))),
    row('normal', cell('Less total expenses'), amountCell(signedDollars(-totals.expenseCents))),
    row('total', cell('Income less expenses'), amountCell(signedDollars(totals.incomeLessExpensesCents))),
  ], true));
  return { title: `Year-End Summary ${input.year}`, blocks };
}

function invoicePage(input: YearEndInput, options: YearEndOptions, totals: YearEndTotals): ReportPage {
  const blocks: ReportBlock[] = [];
  if (options.invoiceList) {
    const invoices = [...input.invoices].sort((a, b) => a.seq - b.seq);
    blocks.push(
      { type: 'heading', text: 'Every invoice' },
      {
        type: 'table',
        columns: [
          { header: 'Invoice #', width: 'fit' },
          { header: 'Date', width: 'fill' },
          { header: 'Before tax', width: 'fit', align: 'right' },
          { header: 'HST', width: 'fit', align: 'right' },
          { header: 'Total', width: 'fit', align: 'right' },
        ],
        showHeader: true,
        rows: [
          ...invoices.map((invoice) => row(
            'normal',
            cell(`${formatInvoiceNumber(invoice.seq, invoice.year)}${invoice.earlier ? ' †' : ''}`),
            cell(invoice.issueDate ? formatIsoDate(invoice.issueDate) : '—'),
            amountCell(formatDollars(invoice.subtotalCents)),
            amountCell(formatDollars(invoice.taxCents)),
            amountCell(formatDollars(invoice.totalCents)),
          )),
          row(
            'subtotal',
            { text: plural(totals.invoiceCount, 'invoice'), colSpan: 2 },
            amountCell(formatDollars(totals.incomeBeforeTaxCents)),
            amountCell(formatDollars(totals.taxCents)),
            amountCell(formatDollars(totals.billedCents)),
          ),
        ],
      },
    );
    if (totals.earlierCount > 0) {
      blocks.push({
        type: 'note',
        text: '† Earlier invoice, entered as a total. The original invoice was made outside this app.',
      });
    }
  }
  if (options.clientBreakdown) {
    blocks.push(
      { type: 'heading', text: 'Income by client' },
      {
        type: 'table',
        columns: [
          { header: 'Client', width: 'fill' },
          { header: 'Inspections', width: 'fit', align: 'right' },
          { header: 'Amount (before tax)', width: 'fit', align: 'right' },
        ],
        showHeader: true,
        rows: [
          ...input.clients.map((client) => row(
            'normal',
            cell(client.clientName || '(no client)'),
            amountCell(String(client.count)),
            amountCell(formatDollars(client.subtotalCents)),
          )),
          ...(totals.earlierCount > 0
            ? [row(
                'normal',
                cell('Earlier invoices (no client detail)'),
                amountCell('—'),
                amountCell(formatDollars(totals.earlierIncomeBeforeTaxCents)),
              )]
            : []),
          row(
            'subtotal',
            { text: 'Income before tax', colSpan: 2 },
            amountCell(formatDollars(totals.incomeBeforeTaxCents)),
          ),
        ],
      },
    );
  }
  return { title: 'Invoices', blocks };
}

/**
 * The year-end report for an accountant: income and expense totals on the first
 * sheet, then (as chosen) every invoice, income by client, and every expense
 * grouped by section and type. Pure.
 */
export function buildYearEndReport(input: YearEndInput, options: YearEndOptions): ReportDoc {
  const totals = yearEndTotals(input);
  const pages: ReportPage[] = [summaryPage(input, options, totals)];
  if (totals.invoiceCount > 0 && (options.invoiceList || options.clientBreakdown)) {
    pages.push(invoicePage(input, options, totals));
  }
  if (options.expenseItems && input.expenses.itemCount > 0) {
    pages.push({ title: 'Expense detail', blocks: expenseDetailBlocks(input.expenses) });
  }
  return {
    byline: `${input.businessName} · prepared ${input.preparedOn}`,
    rangeLabel: `Calendar year ${input.year}`,
    pages,
  };
}
