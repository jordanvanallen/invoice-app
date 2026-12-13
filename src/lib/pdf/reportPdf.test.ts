import { describe, expect, test } from 'vitest';
import { buildReportPdf } from './reportPdf';
import type { ReportDoc } from '../report/reportDoc';

function reportWith(description: string): ReportDoc {
  return {
    byline: 'North Star · prepared 2026-12-13',
    rangeLabel: 'All time',
    pages: [{
      title: 'Expense detail',
      blocks: [{
        type: 'table',
        showHeader: true,
        columns: [
          { header: 'Description', width: 'fill' },
          { header: 'Amount', width: 'fit', align: 'right' },
        ],
        rows: [{ kind: 'normal', cells: [{ text: description }, { text: '$10.00', align: 'right' }] }],
      }],
    }],
  };
}

/** Every `table` node of a pdfmake document, however deeply nested. */
function tables(node: unknown, found: Array<Record<string, unknown>> = []): Array<Record<string, unknown>> {
  if (Array.isArray(node)) node.forEach((entry) => tables(entry, found));
  else if (node && typeof node === 'object') {
    const record = node as Record<string, unknown>;
    if (record.table) found.push(record.table as Record<string, unknown>);
    Object.values(record).forEach((value) => tables(value, found));
  }
  return found;
}

describe('rows in report PDFs', () => {
  test('are kept whole on a page', () => {
    const [table] = tables(buildReportPdf(reportWith('Four winter tires')));
    expect(table.dontBreakRows).toBe(true);
  });

  test('may continue onto the next page when one is long enough to outgrow a page', () => {
    // pdfmake leaves out a row it must keep whole but cannot fit on a page,
    // which silently dropped the expense from the accountant's PDF.
    const [table] = tables(buildReportPdf(reportWith('Brake work. '.repeat(100))));
    expect(table.dontBreakRows).toBe(false);
  });
});
