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

  test('a section heading starts the next page when the rows that open its table were carried there', () => {
    const doc = buildReportPdf(withHeading(3)) as unknown as BreakBefore;
    const heading = headingOf(doc);
    const secondRow = (tables(doc as unknown as Record<string, unknown>)[0].body as Array<Array<Record<string, unknown>>>)[2][0];
    expect(heading.style).toEqual(['sectionHead', 'opens 0:1']);
    expect(secondRow.style).toContain('after-opening 0:1');
    // The column headings and first row fitted under the heading: the second row was tried on that page too.
    expect(doc.pageBreakBefore(heading, { getFollowingNodesOnPage: () => [secondRow] })).toBe(false);
    // They did not, and went overleaf together: the second row is reported on the next page.
    expect(doc.pageBreakBefore(heading, { getFollowingNodesOnPage: () => [] })).toBe(true);
    // Nothing but a heading is ever moved.
    expect(doc.pageBreakBefore({ text: 'Fuel' }, { getFollowingNodesOnPage: () => [] })).toBe(false);
  });

  test('a section heading over a one-row table is judged by the room left on the page', () => {
    const doc = buildReportPdf(withHeading(1)) as unknown as BreakBefore;
    const heading = headingOf(doc);
    expect(heading.style).toBe('sectionHead');
    const at = (verticalRatio: number) => ({ ...heading, startPosition: { pageInnerHeight: 702, verticalRatio } });
    const none = { getFollowingNodesOnPage: () => [] };
    expect(doc.pageBreakBefore(at(0.5), none)).toBe(false);
    expect(doc.pageBreakBefore(at(0.85), none)).toBe(false); // about 105 points left: room for all three
    expect(doc.pageBreakBefore(at(0.93), none)).toBe(true); // about 49 points left: the heading alone would stay
  });

  test('a heading over a table that opens with a long row asks for the room that row needs', () => {
    const level = (description: string) => {
      const report = reportWith(description);
      report.pages[0].blocks.unshift({ type: 'heading', text: 'Vehicle expenses' });
      return headingOf(buildReportPdf(report) as unknown as BreakBefore).headlineLevel as number;
    };
    expect(level('Four winter tires')).toBe(1);
    expect(level('Brake work. '.repeat(35))).toBeGreaterThan(5);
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

  test('one further down is marked, with the two rows after it, so that it can be recognised when stranded', () => {
    const rows = body(buildReportPdf(grouped()));
    // Rows: headings, Fuel, two fill-ups, Tires, the long row (and its continuation), Other.
    expect(rows[4][0]).toMatchObject({ text: 'Tires' });
    expect(rows[4][0].style).toContain('group 0:0:3');
    expect(rows[5][0].style).toContain('after-group 0:0:3');
    expect(rows[6][0].style).toContain('second-after-group 0:0:3');
    // The marks name no style and are on one cell of each row only.
    expect(rows[4][1].style).toBeUndefined();
    // The last heading has nothing under it to be kept with.
    expect(rows[rows.length - 1][0].style ?? []).not.toContain('group 0:0:5');
  });

  test('one left at the foot of a page is reported, and pdfmake is not asked to move it', () => {
    const reported: string[] = [];
    const doc = buildReportPdf(grouped(), { stranded: (key) => reported.push(key) }) as {
      pageBreakBefore(node: unknown, nodes: { getFollowingNodesOnPage(): unknown[] }): boolean;
    };
    const rows = body(doc as unknown as Record<string, unknown>);
    const [tires, rowUnder, rowAfter] = [rows[4][0], rows[5][0], rows[6][0]];
    const onItsPage = (...following: unknown[]) => ({ getFollowingNodesOnPage: () => following });
    // The row under it fitted on its page: the row after that was tried there as well.
    expect(doc.pageBreakBefore(tires, onItsPage(rowUnder, rowAfter))).toBe(false);
    expect(reported).toEqual([]);
    // The heading itself was carried over (pdfmake still reports the page it was first tried on).
    expect(doc.pageBreakBefore(tires, onItsPage())).toBe(false);
    expect(reported).toEqual([]);
    // The row under it was carried over: the row after that is reported on the next page.
    // Moved by pdfmake during layout, the heading would leave an empty shaded band behind.
    expect(doc.pageBreakBefore(tires, onItsPage(rowUnder))).toBe(false);
    expect(reported).toEqual(['0:0:3']);
  });

  test('one with a single row left under it in its table is judged by the room on the page', () => {
    const report = grouped();
    const table = report.pages[0].blocks[0];
    if (table.type !== 'table') throw new Error('fixture');
    table.rows = table.rows.slice(0, 5); // Fuel, two fill-ups, Tires, one row: nothing after it to mark
    const reported: string[] = [];
    const doc = buildReportPdf(report, { stranded: (key) => reported.push(key) }) as {
      pageBreakBefore(node: unknown, nodes: { getFollowingNodesOnPage(): unknown[] }): boolean;
    };
    table.rows[4].cells[0].text = 'One tire';
    const tires = body(buildReportPdf(report))[4][0];
    expect(tires.style).toContain('group-by-room 0:0:3');
    const at = (verticalRatio: number) => ({ ...tires, startPosition: { pageInnerHeight: 702, verticalRatio } });
    doc.pageBreakBefore(at(0.5), { getFollowingNodesOnPage: () => [] });
    expect(reported).toEqual([]);
    doc.pageBreakBefore(at(0.97), { getFollowingNodesOnPage: () => [] });
    expect(reported).toEqual(['0:0:3']);
  });

  test('one just above a heading that starts a page is left unmarked: it is known to be in order', () => {
    // The row told to start a page is reported on its new page whatever came before it, which is
    // how a stranded heading looks. Checked like the others, the heading above was moved as well.
    const report = grouped();
    const table = report.pages[0].blocks[0];
    if (table.type !== 'table') throw new Error('fixture');
    const item = (text: string) => ({ kind: 'normal' as const, cells: [{ text }, { text: '$10.00', align: 'right' as const }] });
    table.rows = [table.rows[0], item('Fill-up'), table.rows[3], item('One tire'), table.rows[5], item('Sundry'), item('Sundry 2'), item('Sundry 3')];
    // Rows of the table: Fuel 0, Fill-up 1, Tires 2, One tire 3, Other 4, three sundries.
    const marksOn = (doc: Record<string, unknown>, row: number) => [body(doc)[row + 1][0].style ?? []].flat();
    expect(marksOn(buildReportPdf(report), 2)).toContain('group 0:0:2');
    const withOtherMoved = buildReportPdf(report, { startPage: new Set(['0:0:4']) });
    expect(body(withOtherMoved)[5][0]).toMatchObject({ text: 'Other', pageBreak: 'before' });
    expect(marksOn(withOtherMoved, 2).some((name) => String(name).startsWith('group'))).toBe(false);
  });

  test('one named to start a page does so in every cell that prints, and is not reported again', () => {
    const doc = buildReportPdf(grouped(), { startPage: new Set(['0:0:3']) });
    const tires = body(doc)[4];
    expect(tires[0]).toMatchObject({ text: 'Tires', pageBreak: 'before' });
    expect(tires[1]).toMatchObject({ text: '$20.00', pageBreak: 'before' });
    expect(tires[0].style ?? []).not.toContain('group 0:0:3');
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
