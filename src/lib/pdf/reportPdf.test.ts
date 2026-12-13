import { describe, expect, test } from 'vitest';
import { buildReportPdf, printableText } from './reportPdf';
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

describe('text in report PDFs', () => {
  test('is left alone when it is ordinary', () => {
    expect(printableText('Four winter tires, 225/65R17')).toBe('Four winter tires, 225/65R17');
    expect(printableText('Windshield-replacement')).toBe('Windshield-replacement');
  });

  test('becomes one run of words whatever kind of line break was pasted in', () => {
    // Each of these starts a new line in pdfmake; enough of them made a row
    // taller than a page, and the row was left out of the PDF.
    for (const lineBreak of ['\n', '\r\n', '\t', '\u2028', '\u2029', '\u0085', '\u000b', '\u000c', '\u001e']) {
      expect(printableText(`Oil${lineBreak}${lineBreak}filter `), JSON.stringify(lineBreak)).toBe('Oil filter');
    }
  });

  test('gives a long run with no spaces places to break, so its column cannot outgrow the page', () => {
    const reference = 'REF' + 'A1B2C3D4E5'.repeat(8);
    const printable = printableText(`Parts ${reference} paid`);
    // Nothing visible is added or lost.
    expect(printable.replaceAll('\u200b', '')).toBe(`Parts ${reference} paid`);
    const longestPiece = Math.max(...printable.split(/[ \u200b]/).map((piece) => [...piece].length));
    expect(longestPiece).toBeLessThanOrEqual(24);
    // Characters outside the basic plane are never cut in half.
    expect(printableText('🚗'.repeat(40)).replaceAll('\u200b', '')).toBe('🚗'.repeat(40));
  });

  test('is made printable in every cell, heading and note', () => {
    const report = reportWith(`Line one\u0085line two ${'X'.repeat(60)}`);
    report.pages[0].blocks.unshift({ type: 'heading', text: 'Vehicle\u2028expenses' }, { type: 'note', text: 'N'.repeat(60) });
    const text = JSON.stringify(buildReportPdf(report));
    expect(text).not.toMatch(/\\u0085|\\u2028|\u0085|\u2028/);
    expect(text).not.toMatch(/[XN]{25}/);
  });
});
