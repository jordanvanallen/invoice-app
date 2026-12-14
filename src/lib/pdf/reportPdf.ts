import type { ReportBlock, ReportDoc, ReportRow, ReportTable } from '../report/reportDoc';
import { assertReportDoc } from '../report/reportDoc';
import { wholeCharacters } from './breakableText';

const TEAL = '#0E7C7B';
const MUTED = '#5A6663';
const INK = '#1C2826';
const GROUP_FILL = '#F1EFEA';

function tableWidths(table: ReportTable): Array<string | number> {
  return table.columns.map((column) => (
    column.width === 'fill' ? '*' : column.width === 'fit' ? 'auto' : column.width
  ));
}

function bodyRow(reportRow: ReportRow, table: ReportTable, roomy: boolean): unknown[] {
  const bold = reportRow.kind === 'group' || reportRow.kind === 'subtotal' || reportRow.kind === 'total';
  const cells: unknown[] = [];
  reportRow.cells.forEach((entry, index) => {
    const column = table.columns[cells.length];
    const right = (entry.align ?? column?.align) === 'right';
    const text = printableText(entry.text);
    cells.push({
      text,
      ...(right ? { alignment: 'right' } : {}),
      // An amount is never wrapped; anything long in its place may be, rather than run off the sheet.
      ...((right && text.length <= ONE_LINE_CHARS) || (roomy && staysOnOneLine(text, column, entry.colSpan)) ? { noWrap: true } : {}),
      ...(bold ? { bold: true } : {}),
      ...(reportRow.kind === 'group' ? { fillColor: GROUP_FILL } : {}),
      ...(reportRow.kind === 'total' && table.boxed ? { color: TEAL, fontSize: 12 } : {}),
      ...(reportRow.kind === 'indent' && index === 0 ? { margin: [14, 0, 0, 0] } : {}),
      ...(entry.colSpan && entry.colSpan > 1 ? { colSpan: entry.colSpan } : {}),
    });
    // pdfmake needs a placeholder cell for every column a span covers.
    for (let extra = 1; extra < (entry.colSpan ?? 1); extra += 1) cells.push({});
  });
  return cells;
}

/**
 * Text as one run of words. Pasted text can carry line breaks, including ones
 * that are not ordinary white space (the Unicode line and paragraph
 * separators, NEXT LINE and the other control characters). Each would start a
 * new line, making a row many lines tall however few characters it has. They
 * all become single spaces, as the on-screen report shows them.
 *
 * (A long run with no spaces in it is made able to wrap for every PDF, where
 * the bytes are generated: see `withBreakableText`.)
 */
export function printableText(text: string): string {
  return text.replace(/[\s\p{Cc}\u2028\u2029]+/gu, ' ').trim();
}

/**
 * A column that is as wide as its contents (a date, a report number, an
 * amount) keeps each of them on one line. Left to wrap, pdfmake narrows such a
 * column to its longest word as soon as another column has a lot of text, and
 * "Dec 5, 2026" is printed as three lines. Anything longer than a short label
 * may still wrap.
 *
 * That is only done in a "roomy" table: one whose content-width columns are
 * all short, with a single column taking the space left over. There the
 * unwrapped columns cannot crowd that column out or push the table off the
 * page, however wide their letters. Any other table is laid out as before.
 */
const ONE_LINE_CHARS = 24;
/** The most characters the content-width columns of a roomy table hold between them. */
const ROOMY_FIT_CHARS = 40;

function staysOnOneLine(text: string, column: ReportTable['columns'][number] | undefined, colSpan = 1): boolean {
  return column?.width === 'fit' && colSpan === 1 && text.length <= ONE_LINE_CHARS;
}

/** The longest text in each column, counting headings and leaving out cells that span columns. */
function longestByColumn(table: ReportTable): number[] {
  const longest = table.columns.map((column) => (table.showHeader ? printableText(column.header).length : 0));
  for (const reportRow of table.rows) {
    let columnIndex = 0;
    for (const entry of reportRow.cells) {
      const span = entry.colSpan ?? 1;
      if (span === 1 && columnIndex < longest.length) {
        longest[columnIndex] = Math.max(longest[columnIndex], printableText(entry.text).length);
      }
      columnIndex += span;
    }
  }
  return longest;
}

function isRoomy(table: ReportTable): boolean {
  if (table.columns.filter((column) => column.width === 'fill').length !== 1) return false;
  if (table.columns.some((column) => column.width !== 'fill' && column.width !== 'fit')) return false;
  const longest = longestByColumn(table);
  const fitChars = table.columns.reduce((sum, column, index) => (column.width === 'fit' ? sum + longest[index] : sum), 0);
  return fitChars <= ROOMY_FIT_CHARS;
}

/**
 * Rows are always kept whole on a page: a row that starts at the foot of one
 * page and carries on overleaf leaves its date and amount behind.
 *
 * pdfmake cannot place a row taller than a page that way, and leaves it out of
 * the PDF altogether while its amount stays in the totals. So no row is
 * allowed to grow that tall: text too long for one row is continued in rows
 * of its own underneath (see `splitLongRow`), each short enough to be kept
 * whole, and a page can turn between any two of them. Text is laid out as one
 * run of words that can always wrap (see `printableText` and
 * `withBreakableText`), so its length bounds its height: 300 characters stay
 * under half a page even in a column only twelve characters wide.
 *
 * In a roomy table (see `isRoomy`) the column that takes the space left over
 * is at least a quarter of the page wide. Even set in the widest letters, one
 * word to a line, 450 characters there stay under a page.
 */
const LONGEST_CELL = 300;
const LONGEST_ROOMY_CELL = 450;
/** About the width of the widest letters at the body text size. */
const WIDEST_LETTER_PT = 9;

/**
 * `text` in pieces of at most `limit` characters. A piece ends at a space
 * when there is one in its last fifth; otherwise it is cut where it is full,
 * between two whole characters. So every piece but the last is nearly full: a
 * short label followed by a long reference ("Receipt: https://…") keeps the
 * start of the reference beside it, rather than standing alone above it.
 * Joined with single spaces where a space was cut out, and with nothing where
 * a run was cut, the pieces are the text again.
 */
export function textInPieces(text: string, limit: number): string[] {
  const pieces: string[] = [];
  let rest = text;
  while (rest.length > limit) {
    const space = rest.lastIndexOf(' ', limit);
    if (space >= limit * 0.8) {
      pieces.push(rest.slice(0, space));
      rest = rest.slice(space + 1);
      continue;
    }
    let cut = 0;
    for (const character of wholeCharacters(rest.slice(0, limit + 16))) {
      if (cut + character.length > limit) break;
      cut += character.length;
    }
    if (cut === 0) cut = limit; // one "character" longer than a whole piece: cut it rather than loop
    pieces.push(rest.slice(0, cut));
    rest = rest.slice(cut);
  }
  pieces.push(rest);
  return pieces;
}

/** The most text one row may hold in a cell of this column (undefined: a cell spanning columns). */
function longestCell(column: ReportTable['columns'][number] | undefined, roomy: boolean): number {
  if (roomy && column?.width === 'fill') return LONGEST_ROOMY_CELL;
  // A column of a set width in points: about half a page of lines at its width, in wide letters.
  if (typeof column?.width === 'number') {
    return Math.min(LONGEST_CELL, Math.max(12, Math.floor(column.width / WIDEST_LETTER_PT) * 25));
  }
  return LONGEST_CELL;
}

/**
 * One report row as the rows it is printed in: itself, or, when a cell holds
 * more text than a row may, a first row with the start of that text and
 * continuation rows with the rest, their other cells empty.
 */
function splitLongRow(reportRow: ReportRow, table: ReportTable, roomy: boolean): ReportRow[] {
  let columnIndex = 0;
  const pieces = reportRow.cells.map((entry) => {
    const column = (entry.colSpan ?? 1) === 1 ? table.columns[columnIndex] : undefined;
    columnIndex += entry.colSpan ?? 1;
    return textInPieces(printableText(entry.text), longestCell(column, roomy));
  });
  const count = Math.max(1, ...pieces.map((cellPieces) => cellPieces.length));
  if (count === 1) return [reportRow];
  return Array.from({ length: count }, (_, part) => ({
    ...reportRow,
    cells: reportRow.cells.map((entry, cellIndex) => ({ ...entry, text: pieces[cellIndex][part] ?? '' })),
  }));
}

/**
 * pdfmake's own `lightHorizontalLines`, except that a continuation row is not
 * ruled off or spaced from the row it continues: the text reads straight on.
 * `continued` holds the positions, in the table body, of the continuation rows.
 */
function linesExceptWithin(continued: ReadonlySet<number>): Record<string, unknown> {
  type TableNode = { table: { body: unknown[]; widths: unknown[]; headerRows?: number } };
  return {
    hLineWidth(line: number, node: TableNode) {
      if (line === 0 || line === node.table.body.length || continued.has(line)) return 0;
      return line === node.table.headerRows ? 2 : 1;
    },
    vLineWidth: () => 0,
    hLineColor: (line: number) => (line === 1 ? 'black' : '#aaa'),
    paddingLeft: (column: number) => (column === 0 ? 0 : 8),
    paddingRight: (column: number, node: TableNode) => (column === node.table.widths.length - 1 ? 0 : 8),
    paddingTop: (rowIndex: number) => (continued.has(rowIndex) ? 0 : 2),
    paddingBottom: (rowIndex: number) => (continued.has(rowIndex + 1) ? 0 : 2),
  };
}

/**
 * Group headings to start a page with, and a way to hear about more.
 *
 * pdfmake keeps the rows that open a table together, and no others. A group
 * heading further down ("Fuel", with its total) can therefore be the last row
 * on a page, with its expenses overleaf. It cannot be told to stay with the
 * row after it; it can be told to start a page. So a report is laid out more
 * than once (see `reportBytes` in ./generate): each layout names, through
 * `stranded`, the group headings it left at the foot of a page, and the next
 * is built with the first of them in `startPage`.
 */
export interface GroupHeadingBreaks {
  /** Keys of the group headings that start a page. */
  startPage?: ReadonlySet<string>;
  /** Called during layout with the key of each group heading left at the foot of a page. */
  stranded?: (key: string) => void;
}

function tableNode(table: ReportTable, where = '', breaks: GroupHeadingBreaks = {}): Record<string, unknown> {
  const roomy = isRoomy(table);
  const header = table.showHeader
    ? [table.columns.map((column) => ({
        text: printableText(column.header),
        style: 'th',
        ...(column.align === 'right' ? { alignment: 'right' } : {}),
        ...(roomy && staysOnOneLine(printableText(column.header), column) ? { noWrap: true } : {}),
      }))]
    : [];
  const body: unknown[][] = [...header];
  const continued = new Set<number>();
  const groupsFirst = leadingGroupRows(table);
  let openingRows = 0; // the rows kept with the column headings: any group headings and the first row under them
  table.rows.forEach((reportRow, rowIndex) => {
    splitLongRow(reportRow, table, roomy).forEach((part, index) => {
      if (index > 0) continued.add(body.length);
      const cells = bodyRow(part, table, roomy);
      const following = table.rows[rowIndex + 1];
      // A group heading further down the table: see `pageBreakBefore` in `buildReportPdf`.
      if (reportRow.kind === 'group' && rowIndex > groupsFirst && index === 0 && following) {
        const key = `${where}:${rowIndex}`;
        // Every cell of the row (pdfmake moves a row to the next page cell by cell), though not the
        // placeholders under a spanning cell.
        const mark = breaks.startPage?.has(key)
          ? { pageBreak: 'before' }
          : { style: `${GROUP_HEADING}${key}`, headlineLevel: rowLines(following, table, roomy) };
        for (const cell of cells as Array<Record<string, unknown>>) {
          if (typeof cell.text === 'string') Object.assign(cell, mark);
        }
      }
      body.push(cells);
      if (rowIndex < groupsFirst || (rowIndex === groupsFirst && index === 0)) openingRows += 1;
    });
  });
  const node = {
    table: {
      // The column headings are never left at the foot of a page with no row under them, nor is a
      // group heading that opens the table.
      ...(table.showHeader ? { headerRows: 1, keepWithHeaderRows: Math.max(1, openingRows) } : {}),
      dontBreakRows: true,
      widths: tableWidths(table),
      body,
    },
    // The built-in layout wherever it will do, so that those tables come out exactly as before.
    layout: table.boxed ? 'noBorders' : continued.size > 0 ? linesExceptWithin(continued) : 'lightHorizontalLines',
  };
  if (!table.boxed) return node;
  return {
    margin: [0, 16, 0, 0],
    table: { widths: ['*'], body: [[node]] },
    layout: {
      hLineWidth: () => 1.2,
      vLineWidth: () => 1.2,
      hLineColor: () => TEAL,
      vLineColor: () => TEAL,
      paddingLeft: () => 6,
      paddingRight: () => 6,
      paddingTop: () => 4,
      paddingBottom: () => 4,
    },
  };
}

/**
 * Room, in points, that a section heading needs beneath its top edge to be worth starting on a
 * page: the heading, the column headings of the table under it, and that table's first row.
 * (The column headings are kept with the first row, so without the room both go to the next
 * page and the heading would be left behind on its own.)
 */
const HEADING_PT = 34;
/** Starts the mark on the cells of a group heading inside a table, for `pageBreakBefore`; its key follows. Not a real style. */
const GROUP_HEADING = 'groupHeading ';
const COLUMN_HEADINGS_PT = 18;
const ROW_PT = 8;
const LINE_PT = 12;

/** A generous count of the lines a row takes (never too few). */
function rowLines(reportRow: ReportRow, table: ReportTable, roomy: boolean): number {
  const [printedFirst] = splitLongRow(reportRow, table, roomy);
  let columnIndex = 0;
  let lines = 1;
  for (const entry of printedFirst.cells) {
    const column = (entry.colSpan ?? 1) === 1 ? table.columns[columnIndex] : undefined;
    columnIndex += entry.colSpan ?? 1;
    // As few as 18 of the widest letters fit a line of the description column of a roomy table; 12 elsewhere.
    const perLine = roomy && column?.width === 'fill' ? 18 : 12;
    lines = Math.max(lines, Math.ceil(printableText(entry.text).length / perLine));
  }
  return lines;
}

/** How many rows open a table as group headings ("Fuel", "Office supplies") before its first ordinary row. */
function leadingGroupRows(table: ReportTable): number {
  const first = table.rows.findIndex((reportRow) => reportRow.kind !== 'group');
  return first === -1 ? table.rows.length : first;
}

/**
 * A generous count of the lines taken by what opens a table and is kept together with its column
 * headings: any group headings, and the first row under them.
 */
function openingLines(table: ReportTable): number {
  const roomy = isRoomy(table);
  const groups = leadingGroupRows(table);
  const first = table.rows[groups];
  // Two lines' worth for each group heading: its own line and the space around it.
  return groups * 2 + (first ? rowLines(first, table, roomy) : 1);
}

function blockNode(block: ReportBlock, next: ReportBlock | undefined, where: string, breaks: GroupHeadingBreaks): Record<string, unknown> {
  if (block.type === 'heading') {
    return {
      text: printableText(block.text),
      style: 'sectionHead',
      margin: [0, 16, 0, 4],
      // Carried to `pageBreakBefore` below, which is given this field and little else.
      headlineLevel: next?.type === 'table' ? openingLines(next) : 1,
    };
  }
  if (block.type === 'note') return { text: printableText(block.text), style: 'note', margin: [0, 6, 0, 0] };
  return tableNode(block, where, breaks);
}

/** A pdfmake document for a report: one titled part per sheet, with page numbers. Pure. */
export function buildReportPdf(report: ReportDoc, breaks: GroupHeadingBreaks = {}): Record<string, unknown> {
  assertReportDoc(report);
  const content = report.pages.flatMap((page, index) => [
    {
      text: printableText(page.title),
      fontSize: 22,
      bold: true,
      color: TEAL,
      ...(index > 0 ? { pageBreak: 'before' } : {}),
    },
    { text: printableText(report.byline), color: MUTED, margin: [0, 2, 0, 0] },
    { text: printableText(report.rangeLabel), color: MUTED, fontSize: 9, margin: [0, 2, 0, 12] },
    ...page.blocks.map((block, blockIndex) => blockNode(block, page.blocks[blockIndex + 1], `${index}:${blockIndex}`, breaks)),
  ]);
  return {
    pageSize: 'LETTER',
    pageMargins: [40, 40, 40, 50],
    defaultStyle: { fontSize: 10, color: INK },
    content,
    // A section heading is never left at the foot of a page with nothing under it: where there is
    // not room below it for the column headings and the first row, it starts the next page.
    // (pdfmake cannot be asked what follows the heading on its page: for rows it has moved
    // overleaf together, it still reports the page it first tried them on.)
    pageBreakBefore: (node: {
      style?: unknown;
      headlineLevel?: number;
      startPosition?: { pageInnerHeight: number; verticalRatio: number };
    }) => {
      if (!node.startPosition) return false;
      const roomLeft = node.startPosition.pageInnerHeight * (1 - node.startPosition.verticalRatio);
      const rowUnder = ROW_PT + (node.headlineLevel ?? 1) * LINE_PT;
      if (node.style === 'sectionHead') return roomLeft < HEADING_PT + COLUMN_HEADINGS_PT + rowUnder;
      // A group heading inside a table ("Fuel") with no room beneath it for the first row of its
      // group is reported, not moved: moved here, pdfmake leaves an empty shaded band where the
      // row was. The report is built again with that heading starting a page (`GroupHeadingBreaks`).
      if (typeof node.style === 'string' && node.style.startsWith(GROUP_HEADING) && roomLeft < ROW_PT + LINE_PT + rowUnder) {
        breaks.stranded?.(node.style.slice(GROUP_HEADING.length));
      }
      return false;
    },
    footer: (currentPage: number, pageCount: number) => ({
      text: `Page ${currentPage} of ${pageCount}`,
      alignment: 'right',
      color: MUTED,
      fontSize: 8,
      margin: [40, 16, 40, 0],
    }),
    styles: {
      th: { bold: true, color: TEAL, fontSize: 8 },
      sectionHead: { bold: true, color: TEAL, fontSize: 12 },
      note: { color: MUTED, fontSize: 9 },
    },
  };
}
