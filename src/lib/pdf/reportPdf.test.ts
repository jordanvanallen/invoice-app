import { describe, expect, test } from 'vitest';
import { buildReportPdf, printableText, textInPieces } from './reportPdf';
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

/** Every node that holds a table, with the layout beside it. */
function tablesWithLayout(node: unknown, found: Array<Record<string, unknown>> = []): Array<Record<string, unknown>> {
  if (Array.isArray(node)) node.forEach((entry) => tablesWithLayout(entry, found));
  else if (node && typeof node === 'object') {
    const record = node as Record<string, unknown>;
    if (record.table) found.push(record);
    Object.values(record).forEach((value) => tablesWithLayout(value, found));
  }
  return found;
}

describe('rows in report PDFs', () => {
  test('are kept whole on a page', () => {
    const [table] = tables(buildReportPdf(reportWith('Four winter tires')));
    expect(table.dontBreakRows).toBe(true);
  });

  test('text too long for one row is continued in rows of its own, each still kept whole', () => {
    // pdfmake leaves out a row it must keep whole but cannot fit on a page,
    // which silently dropped the expense from the accountant's PDF. Letting
    // rows break instead split ordinary rows in the same table across pages.
    const description = 'Brake work. '.repeat(100).trim();
    const [table] = tables(buildReportPdf(reportWith(description)));
    const rows = (table.body as Array<Array<{ text: string }>>).slice(1); // without the heading row
    expect(table.dontBreakRows).toBe(true);
    expect(rows.length).toBeGreaterThan(2);
    for (const [text] of rows) expect(text.text.length).toBeLessThanOrEqual(450);
    // Nothing lost and nothing repeated: the pieces are the description.
    expect(rows.map(([text]) => text.text).join(' ')).toBe(description);
    // The amount is printed once, beside the start of the text.
    expect(rows.map(([, amount]) => amount.text)).toEqual(['$10.00', ...rows.slice(1).map(() => '')]);
  });

  test('a continuation row is not ruled off or spaced from the row it continues', () => {
    const report = reportWith('Brake work. '.repeat(100).trim());
    const table = report.pages[0].blocks[0];
    if (table.type !== 'table') throw new Error('fixture');
    table.rows.push({ kind: 'normal', cells: [{ text: 'Car wash' }, { text: '$22.00', align: 'right' }] });
    const [built] = tables(buildReportPdf(report)) as Array<Record<string, unknown>>;
    const body = built.body as unknown[];
    const node = { table: { body, widths: built.widths as unknown[], headerRows: 1 } };
    const layout = tablesWithLayout(buildReportPdf(report))[0].layout as Record<string, (index: number, node: unknown) => number>;
    const last = body.length - 1; // "Car wash", an ordinary row after the continued one
    expect(layout.hLineWidth(1, node)).toBe(2); // under the headings, as always
    expect(layout.hLineWidth(2, node)).toBe(0); // inside the long text
    expect(layout.paddingTop(2, node)).toBe(0);
    expect(layout.paddingBottom(1, node)).toBe(0);
    expect(layout.hLineWidth(last, node)).toBe(1); // between the long text and the next expense
    expect(layout.paddingTop(last, node)).toBe(2);
    expect(layout.paddingBottom(last - 1, node)).toBe(2);
  });

  test('a table with no long text is laid out by pdfmake exactly as before', () => {
    expect(tablesWithLayout(buildReportPdf(reportWith('Four winter tires')))[0].layout).toBe('lightHorizontalLines');
  });
});

describe('long text cut into pieces', () => {
  test('is cut at spaces, and the pieces join back into the text', () => {
    const text = 'one two three four five six seven eight nine ten';
    const pieces = textInPieces(text, 12);
    expect(pieces.every((piece) => piece.length <= 12)).toBe(true);
    expect(pieces.join(' ')).toBe(text);
    expect(textInPieces('short', 12)).toEqual(['short']);
    expect(textInPieces('', 12)).toEqual(['']);
  });

  test('a run with no spaces is cut where it must be, never through one character', () => {
    expect(textInPieces('ABCDEFGHIJKLMNOPQRSTUVWXYZ', 10)).toEqual(['ABCDEFGHIJ', 'KLMNOPQRST', 'UVWXYZ']);
    const pieces = textInPieces(`${'x'.repeat(9)}\u{1F697}${'y'.repeat(5)}`, 10);
    expect(pieces.join('')).toBe(`${'x'.repeat(9)}\u{1F697}${'y'.repeat(5)}`);
    expect(pieces[0]).toBe('x'.repeat(9));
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

  test('a longer one is continued in a second row', () => {
    const [table] = tables(buildReportPdf(expenseList('Brake work. '.repeat(40)))); // about 480 characters
    expect(table.dontBreakRows).toBe(true);
    expect((table.body as unknown[]).length).toBe(3); // headings, the row, its continuation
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
    // ...and its description is continued sooner: the column may be narrower there.
    expect((built.body as unknown[]).length).toBe(3);
  });

  test('long text in a narrow column is continued too', () => {
    const [table] = tables(buildReportPdf(expenseList('Tires', 'Reference '.repeat(35))));
    const rows = (table.body as Array<Array<{ text: string }>>).slice(1);
    expect(rows.length).toBe(2);
    expect(rows.map(([date]) => date.text).join(' ')).toBe('Reference '.repeat(35).trim());
    expect(rows.map(([, description]) => description.text)).toEqual(['Tires', '']);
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
