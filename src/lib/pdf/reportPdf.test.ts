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
    const pieces = textInPieces(text, 20);
    expect(pieces).toEqual(['one two three four', 'five six seven eight', 'nine ten']);
    expect(pieces.join(' ')).toBe(text);
    expect(textInPieces('short', 12)).toEqual(['short']);
    expect(textInPieces('', 12)).toEqual(['']);
  });

  test('a short label is not left on its own above a long reference', () => {
    // Cut at the only space, "Receipt:" stood alone beside the amount and the whole link began in the
    // row below, which could be the next page.
    const link = `https://receipts.example.com/${'a1b2c3d4e5'.repeat(60)}`;
    const [first, second] = textInPieces(`Receipt: ${link}`, 450);
    expect(first.length).toBe(450);
    expect(first.startsWith('Receipt: https://receipts.example.com/')).toBe(true);
    expect(first + second).toBe(`Receipt: ${link}`);
  });

  test('an accent is never cut from its letter', () => {
    const accented = 'e\u0301'; // e followed by a combining acute accent
    const text = `${'x'.repeat(9)}${accented}${'y'.repeat(9)}`;
    const pieces = textInPieces(text, 10);
    expect(pieces.join('')).toBe(text);
    expect(pieces[0]).toBe('x'.repeat(9)); // not "xxxxxxxxxe" with the accent starting the next piece
    expect(pieces[1].startsWith(accented)).toBe(true);
  });

  test('a letter with more marks than the look-ahead holds is still kept whole', () => {
    const pile = `e${'\u0301'.repeat(1300)}`;
    const pieces = textInPieces(`${pile}B`, 300);
    expect(pieces).toEqual([pile, 'B']);
  });

  test('a space with an accent written on it is not where the text is cut', () => {
    const text = `${'x'.repeat(9)} \u0301${'y'.repeat(6)}`;
    const pieces = textInPieces(text, 10);
    expect(pieces.some((piece) => piece.startsWith('\u0301'))).toBe(false);
    expect(pieces.join('')).toBe(text);
  });

  test('a letter piled with more marks than a piece holds is kept in one piece', () => {
    const pile = `e${'\u0301'.repeat(14)}`;
    const pieces = textInPieces(`abc${pile}def`, 10);
    expect(pieces).toContain(pile);
    expect(pieces.join('')).toBe(`abc${pile}def`);
  });

  test('a run with no spaces is cut where it must be, never through one character', () => {
    expect(textInPieces('ABCDEFGHIJKLMNOPQRSTUVWXYZ', 10)).toEqual(['ABCDEFGHIJ', 'KLMNOPQRST', 'UVWXYZ']);
    const pieces = textInPieces(`${'x'.repeat(9)}\u{1F697}${'y'.repeat(5)}`, 10);
    expect(pieces.join('')).toBe(`${'x'.repeat(9)}\u{1F697}${'y'.repeat(5)}`);
    expect(pieces[0]).toBe('x'.repeat(9));
  });
});

describe('headings in report PDFs', () => {
  test('column headings are kept with the first row under them', () => {
    const [table] = tables(buildReportPdf(reportWith('Four winter tires')));
    expect(table).toMatchObject({ headerRows: 1, keepWithHeaderRows: 1 });
  });

  function withHeading(rows: number): ReportDoc {
    const report = reportWith('Four winter tires');
    const table = report.pages[0].blocks[0];
    if (table.type !== 'table') throw new Error('fixture');
    table.rows = Array.from({ length: rows }, (_, index) => ({ kind: 'normal' as const, cells: [{ text: `Tire ${index + 1}` }, { text: '$10.00', align: 'right' as const }] }));
    report.pages[0].blocks.unshift({ type: 'heading', text: 'Vehicle expenses' });
    return report;
  }
  type BreakBefore = { content: Array<Record<string, unknown>>; pageBreakBefore(node: unknown, nodes: { getFollowingNodesOnPage(): unknown[] }): boolean };
  const headingOf = (doc: BreakBefore) => doc.content.find((node) => [node.style].flat().includes('sectionHead'))!;

  test('a section heading starts the next page when the first row of its table was carried there', () => {
    // One row is enough to judge by: the heading and that row are on the same page, or they are not.
    for (const rows of [1, 3]) {
      const doc = buildReportPdf(withHeading(rows)) as unknown as BreakBefore;
      const heading = headingOf(doc);
      const firstRow = (tables(doc as unknown as Record<string, unknown>)[0].body as Array<Array<Record<string, unknown>>>)[1][0];
      // The row is named, so that pdfmake reports it on the page it really lands on.
      expect(firstRow.id).toBe('row 0:1/1');
      expect(heading.style).toEqual(['sectionHead', 'row-under row 0:1/1']);
      expect(doc.pageBreakBefore(heading, { getFollowingNodesOnPage: () => [firstRow] })).toBe(false);
      // The column headings and first row did not fit under it and went overleaf together.
      expect(doc.pageBreakBefore(heading, { getFollowingNodesOnPage: () => [] })).toBe(true);
    }
  });

  test('nothing but a heading is ever moved, and a heading with no table under it is left alone', () => {
    const report = reportWith('Four winter tires');
    report.pages[0].blocks.push({ type: 'heading', text: 'Notes' }, { type: 'note', text: 'None.' });
    const doc = buildReportPdf(report) as unknown as BreakBefore;
    const none = { getFollowingNodesOnPage: () => [] };
    expect(headingOf(doc).style).toBe('sectionHead');
    expect(doc.pageBreakBefore(headingOf(doc), none)).toBe(false);
    expect(doc.pageBreakBefore({ text: 'Fuel' }, none)).toBe(false);
  });
});

describe('group headings in report PDFs', () => {
  function grouped(): ReportDoc {
    const report = reportWith('Fill-up');
    const table = report.pages[0].blocks[0];
    if (table.type !== 'table') throw new Error('fixture');
    const group = (label: string) => ({ kind: 'group' as const, cells: [{ text: label }, { text: '$20.00', align: 'right' as const }] });
    const item = (text: string) => ({ kind: 'normal' as const, cells: [{ text }, { text: '$10.00', align: 'right' as const }] });
    table.rows = [group('Fuel'), item('Fill-up one'), item('Fill-up two'), group('Tires'), item('Brake work. '.repeat(30)), group('Other')];
    return report;
  }
  type Cell = Record<string, unknown>;
  const body = (doc: Record<string, unknown>) => tables(doc)[0].body as Cell[][];

  test('one that opens a table is kept with the column headings and the first row under it', () => {
    const [table] = tables(buildReportPdf(grouped()));
    expect(table).toMatchObject({ headerRows: 1, keepWithHeaderRows: 2 });
    // It needs no mark: pdfmake keeps those rows together itself.
    expect(body(buildReportPdf(grouped()))[1][0].style).toBeUndefined();
  });

  test('one that opens a table with a great deal of text is not kept with the first row under it', () => {
    // Column headings, every continuation of the name and the first expense, kept together, were
    // taller than a page: pdfmake left the expense out of the PDF while its amount stayed in the total.
    const report = grouped();
    const table = report.pages[0].blocks[0];
    if (table.type !== 'table') throw new Error('fixture');
    table.rows[0].cells[0].text = 'Fuel and everything to do with it. '.repeat(90);
    const [built] = tables(buildReportPdf(report));
    expect(built).toMatchObject({ headerRows: 1, keepWithHeaderRows: 1 });
  });

  test('one further down is tied to the row under it, and both are named', () => {
    const rows = body(buildReportPdf(grouped()));
    // Rows: headings, Fuel, two fill-ups, Tires, the long row, Other.
    // (The last mark says where the row is, for moving it: see the tests below.)
    expect(rows[4][0]).toMatchObject({ text: 'Tires', id: 'row 0:0/4', style: ['group 0:0:3', 'row-under row 0:0/5', 'row-at 0:0/4'] });
    expect(rows[5][0].id).toBe('row 0:0/5');
    // The marks are on one cell of each row only.
    expect(rows[4][1].style).toBeUndefined();
    // The last heading has nothing under it to be kept with.
    expect(rows[rows.length - 1][0].style).toBeUndefined();
  });

  type Layout = {
    pageBreakBefore(node: unknown, nodes: { getFollowingNodesOnPage(): unknown[] }): boolean;
  };
  /** As pdfmake does before any of a table's cells: show the layout the table itself. */
  function showTable(doc: Layout): Cell[][] {
    const table = (doc as unknown as { content: Array<{ table?: { body: Cell[][] }; style?: unknown }> }).content.find((node) => node.table);
    if (!table?.table) throw new Error('fixture');
    expect(table.style).toBe('table 0:0');
    expect(doc.pageBreakBefore(table, { getFollowingNodesOnPage: () => [] })).toBe(false);
    return table.table.body;
  }

  test('one left at the foot of a page is moved to the next, every cell of its row', () => {
    const reported: string[] = [];
    const doc = buildReportPdf(grouped(), { stranded: (key) => reported.push(key) }) as Layout;
    const rows = showTable(doc);
    const [tires, rowUnder] = [rows[4][0], rows[5][0]];
    // The row under it is on its page.
    expect(doc.pageBreakBefore(tires, { getFollowingNodesOnPage: () => [rowUnder] })).toBe(false);
    expect(rows[4].map((cell) => cell.pageBreak)).toEqual([undefined, undefined]);
    // The row under it was carried overleaf: pdfmake is asked to lay the report out again with the
    // heading starting a page. Told only the one cell, it would leave an empty shaded band behind.
    expect(doc.pageBreakBefore(tires, { getFollowingNodesOnPage: () => [] })).toBe(true);
    expect(rows[4].map((cell) => cell.pageBreak)).toEqual(['before', 'before']);
    // No other row is touched, and there is nothing to build the report again for.
    expect(rows.flat().filter((cell) => cell.pageBreak).length).toBe(2);
    expect(reported).toEqual([]);
  });

  test('a cell that spans columns takes its row with it, but not the placeholders under it', () => {
    const report = grouped();
    const table = report.pages[0].blocks[0];
    if (table.type !== 'table') throw new Error('fixture');
    table.columns = [{ header: 'Date', width: 'fit' }, ...table.columns];
    table.rows = table.rows.map((entry) => (entry.kind === 'group'
      ? { ...entry, cells: [{ ...entry.cells[0], colSpan: 2 }, entry.cells[1]] }
      : { ...entry, cells: [{ text: 'Dec 5, 2026' }, ...entry.cells] }));
    const doc = buildReportPdf(report) as Layout;
    const rows = showTable(doc);
    // (As pdfmake holds them once it has measured the table.)
    rows[4][1] = { _span: true, text: '' };
    expect(doc.pageBreakBefore(rows[4][0], { getFollowingNodesOnPage: () => [] })).toBe(true);
    expect(rows[4].map((cell) => cell.pageBreak)).toEqual(['before', undefined, 'before']);
  });

  test('past the time allowed for moving headings, one is left where it is', () => {
    const reported: string[] = [];
    const doc = buildReportPdf(grouped(), { moveForMs: 0, stranded: (key) => reported.push(key) }) as Layout;
    const rows = showTable(doc);
    expect(doc.pageBreakBefore(rows[4][0], { getFollowingNodesOnPage: () => [] })).toBe(false);
    expect(rows[4].map((cell) => cell.pageBreak)).toEqual([undefined, undefined]);
    // Building the report again would only run out of time again.
    expect(reported).toEqual([]);
  });

  test('one whose name runs to several rows is judged by its last row and the row under that', () => {
    const report = grouped();
    const table = report.pages[0].blocks[0];
    if (table.type !== 'table') throw new Error('fixture');
    table.rows[3].cells[0].text = 'Tires and everything to do with them. '.repeat(12); // about 460 characters: two rows
    const rows = body(buildReportPdf(report));
    // Rows: headings, Fuel, two fill-ups, Tires (4 and 5), the long row (6), Other.
    expect(rows[4][0].style).toBeUndefined();
    // (No mark for where it is: a heading in two rows is not moved during layout.)
    expect(rows[5][0].style).toEqual(['group 0:0:3', 'row-under row 0:0/6']);
    // Left at the foot of a page, it is reported instead...
    const reported: string[] = [];
    const doc = buildReportPdf(report, { stranded: (key) => reported.push(key) }) as Layout;
    const shown = showTable(doc);
    expect(doc.pageBreakBefore(shown[5][0], { getFollowingNodesOnPage: () => [] })).toBe(false);
    expect(shown.flat().filter((cell) => cell.pageBreak)).toEqual([]);
    expect(reported).toEqual(['0:0:3']);
    // ...and the report is built again with it starting a page, from its first row.
    const moved = body(buildReportPdf(report, { startPage: new Set(['0:0:3']) }));
    expect(moved[4][0].pageBreak).toBe('before');
    expect(moved[5][0].pageBreak).toBeUndefined();
  });

  test('the row under it counts as on its page only when that is the first page pdfmake lists for it', () => {
    // A carried row of several lines is listed on both pages ([3, 2]): its first line's page is
    // corrected, the others still give the page first tried.
    const doc = buildReportPdf(grouped()) as Layout;
    const rows = showTable(doc);
    const tires = { ...rows[4][0], pageNumbers: [2] };
    expect(doc.pageBreakBefore(tires, { getFollowingNodesOnPage: () => [{ ...rows[5][0], pageNumbers: [2, 3] }] })).toBe(false);
    expect(doc.pageBreakBefore(tires, { getFollowingNodesOnPage: () => [{ ...rows[5][0], pageNumbers: [3, 2] }] })).toBe(true);
  });

  test('a line with nothing of its own under it is not a heading to be kept with what follows', () => {
    const report = grouped();
    const table = report.pages[0].blocks[0];
    if (table.type !== 'table') throw new Error('fixture');
    const line = (kind: 'group' | 'indent' | 'total', text: string) => ({ kind, cells: [{ text }, { text: '$0.00', align: 'right' as const }] });
    // The "by type" table: Vehicle with two types, General/Admin with none, the older unsorted expenses, the total.
    table.rows = [line('group', 'Vehicle expenses'), line('indent', 'Fuel'), line('indent', 'Tires'), line('group', 'General/Admin expenses'), line('group', 'Older expenses, not sorted yet'), line('total', 'Total expenses')];
    const rows = body(buildReportPdf(report));
    expect(rows[4][0].style).toBeUndefined(); // General/Admin: followed by another section line
    // The line before the closing total is tied to it for another reason: so that the total is
    // never the only line on the last page.
    expect(rows[5][0].style).toEqual(['group 0:0:4', 'row-under row 0:0/6', 'row-at 0:0/5']);
  });

  test('the row before a closing total is kept with it, unless a heading already brings it along', () => {
    const report = grouped();
    const table = report.pages[0].blocks[0];
    if (table.type !== 'table') throw new Error('fixture');
    const item = (text: string) => ({ kind: 'normal' as const, cells: [{ text }, { text: '$10.00', align: 'right' as const }] });
    const subtotal = { kind: 'subtotal' as const, cells: [{ text: 'Vehicle expenses total' }, { text: '$40.00', align: 'right' as const }] };
    // Fuel with two expenses, then the section total: the last expense is tied to the total.
    table.rows = [table.rows[0], item('Fill-up'), item('Fill-up 2'), table.rows[3], item('Tire'), item('Tire 2'), subtotal];
    let rows = body(buildReportPdf(report));
    expect(rows[6][0].style).toEqual(['group 0:0:5', 'row-under row 0:0/7', 'row-at 0:0/6']);
    // Tires with a single expense: the heading is tied to the total, and the expense comes with it.
    table.rows = [table.rows[0], item('Fill-up'), item('Fill-up 2'), table.rows[3], item('Tire'), subtotal];
    rows = body(buildReportPdf(report));
    expect(rows[4][0].style).toEqual(['group 0:0:3', 'row-under row 0:0/6', 'row-at 0:0/4']);
    expect(rows[5][0].style).toBeUndefined();
  });

  test('two headings in a row go together: the first is tied to the first expense under the second', () => {
    const report = grouped();
    const table = report.pages[0].blocks[0];
    if (table.type !== 'table') throw new Error('fixture');
    const item = (text: string) => ({ kind: 'normal' as const, cells: [{ text }, { text: '$10.00', align: 'right' as const }] });
    table.rows = [table.rows[0], item('Fill-up'), table.rows[3], table.rows[5], item('Sundry'), item('Sundry 2')];
    const rows = body(buildReportPdf(report));
    // Rows: headings, Fuel, Fill-up, Tires (3), Other (4), Sundry (5).
    expect(rows[3][0].style).toEqual(['group 0:0:2', 'row-under row 0:0/5', 'row-at 0:0/3']);
    expect(rows[4][0].style).toBeUndefined();
  });

  test('a forced page break two rows below does not disturb the heading above', () => {
    // Judged by the row after next, as it once was, that heading looked stranded as soon as the
    // heading below it was given its page break, and was moved as well.
    const report = grouped();
    const table = report.pages[0].blocks[0];
    if (table.type !== 'table') throw new Error('fixture');
    const item = (text: string) => ({ kind: 'normal' as const, cells: [{ text }, { text: '$10.00', align: 'right' as const }] });
    table.rows = [table.rows[0], item('Fill-up'), table.rows[3], item('One tire'), table.rows[5], item('Sundry'), item('Sundry 2')];
    const doc = buildReportPdf(report, { startPage: new Set(['0:0:4']) }) as Layout;
    const rows = showTable(doc);
    expect(rows[5][0]).toMatchObject({ text: 'Other', pageBreak: 'before' });
    // Tires (row 3) and its one expense (row 4) are on the same page; Other is on the next.
    expect(doc.pageBreakBefore(rows[3][0], { getFollowingNodesOnPage: () => [rows[4][0]] })).toBe(false);
    expect(rows[3][0].pageBreak).toBeUndefined();
  });

  test('one named to start a page does so in every cell that prints, and is not reported again', () => {
    const doc = buildReportPdf(grouped(), { startPage: new Set(['0:0:3']) });
    const tires = body(doc)[4];
    expect(tires[0]).toMatchObject({ text: 'Tires', pageBreak: 'before' });
    expect(tires[1]).toMatchObject({ text: '$20.00', pageBreak: 'before' });
    expect(tires[0].style).toBeUndefined();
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

  test('an amount is never wrapped, but long text in its place can be', () => {
    const amountOf = (amount: string) => {
      const report = reportWith('Tires');
      const table = report.pages[0].blocks[0];
      if (table.type !== 'table') throw new Error('fixture');
      table.rows[0].cells[1].text = amount;
      return (tables(buildReportPdf(report))[0].body as Array<Array<Record<string, unknown>>>)[1][1];
    };
    expect(amountOf('$1,234,567.89').noWrap).toBe(true);
    expect(amountOf('See the attached statement for this amount').noWrap).toBeUndefined();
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
