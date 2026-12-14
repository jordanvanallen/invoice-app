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

describe('columns as wide as their contents', () => {
  function expenseList(description: string, date = 'Dec 5, 2026'): ReportDoc {
    const report = reportWith(description);
    const table = report.pages[0].blocks[0];
    if (table.type !== 'table') throw new Error('fixture');
    table.columns = [{ header: 'Date', width: 'fit' }, ...table.columns];
    table.rows = table.rows.map((entry) => ({ ...entry, cells: [{ text: date }, ...entry.cells] }));
    return report;
  }
  const cellsOf = (report: ReportDoc) => (tables(buildReportPdf(report))[0].body as Array<Array<Record<string, unknown>>>);

  test('keep a date on one line, so a long description beside it cannot stack it word by word', () => {
    const [header, row] = cellsOf(expenseList('Brake work. '.repeat(30)));
    expect(row[0]).toMatchObject({ text: 'Dec 5, 2026', noWrap: true });
    expect(header[0]).toMatchObject({ text: 'Date', noWrap: true });
    // The description takes the space left over and wraps.
    expect(row[1].noWrap).toBeUndefined();
  });

  test('still let anything longer than a short label wrap, so the table cannot leave the page', () => {
    const [, row] = cellsOf(expenseList('Tires', 'Sometime in the first week of December 2026'));
    expect(row[0].noWrap).toBeUndefined();
  });

  test('an ordinary long description does not cost the table its unbroken rows', () => {
    const [table] = tables(buildReportPdf(expenseList('Brake work. '.repeat(35)))); // about 420 characters
    expect(table.dontBreakRows).toBe(true);
  });

  test('a very long description still lets rows continue onto the next page', () => {
    const [table] = tables(buildReportPdf(expenseList('Brake work. '.repeat(40)))); // about 480 characters
    expect(table.dontBreakRows).toBe(false);
  });

  test('a table whose narrow columns are not all short is laid out as it always was', () => {
    // A long report number next to the date: together they could crowd the description out.
    const report = expenseList('Brake work. '.repeat(35));
    const table = report.pages[0].blocks[0];
    if (table.type !== 'table') throw new Error('fixture');
    table.columns = [...table.columns, { header: 'Reference', width: 'fit' }];
    table.rows = table.rows.map((entry) => ({ ...entry, cells: [...entry.cells, { text: 'REF-2026-00000000000123456' }] }));
    const [built] = tables(buildReportPdf(report));
    const [, row] = built.body as Array<Array<Record<string, unknown>>>;
    expect(row[0].noWrap).toBeUndefined();
    expect(built.dontBreakRows).toBe(false);
  });

  test('long text in a narrow column does: it could outgrow a page', () => {
    const [table] = tables(buildReportPdf(expenseList('Tires', 'Reference '.repeat(35))));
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

  test('is made printable in every cell, heading and note', () => {
    const report = reportWith(`Line one\u0085line two ${'X'.repeat(60)}`);
    report.pages[0].blocks.unshift({ type: 'heading', text: 'Vehicle\u2028expenses' }, { type: 'note', text: 'N'.repeat(60) });
    const text = JSON.stringify(buildReportPdf(report));
    expect(text).not.toMatch(/\\u0085|\\u2028|\u0085|\u2028/);
  });
});
