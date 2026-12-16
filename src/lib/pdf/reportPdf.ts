import type { ReportBlock, ReportDoc, ReportRow, ReportTable } from '../report/reportDoc';
import { assertReportDoc } from '../report/reportDoc';
import { wholeCharacters } from './breakableText';
import { mainFontCovers } from './fontCoverage';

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
      ...((right && roomFor(text) <= ONE_LINE_CHARS) || (roomy && staysOnOneLine(text, column, entry.colSpan)) ? { noWrap: true } : {}),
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
 * How much room text takes, in characters of the main font. The limits below
 * are counts of characters, worked out for that font's letters. Chinese,
 * Japanese and Korean characters and emoji (see ./fontCoverage) are up to
 * twice as wide, so text holding any counts double.
 */
function roomFor(text: string): number {
  return mainFontCovers(text) ? text.length : text.length * 2;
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
  return column?.width === 'fit' && colSpan === 1 && roomFor(text) <= ONE_LINE_CHARS;
}

/** The longest text in each column (see `roomFor`), counting headings and leaving out cells that span columns. */
function longestByColumn(table: ReportTable): number[] {
  const longest = table.columns.map((column) => (table.showHeader ? roomFor(printableText(column.header)) : 0));
  for (const reportRow of table.rows) {
    let columnIndex = 0;
    for (const entry of reportRow.cells) {
      const span = entry.colSpan ?? 1;
      if (span === 1 && columnIndex < longest.length) {
        longest[columnIndex] = Math.max(longest[columnIndex], roomFor(printableText(entry.text)));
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
/** The most text, in characters, in the rows kept together with a table's column headings. */
const MOST_OPENING_TEXT = 900;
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
    // (Not a space with an accent written on it: the accent would open the next piece.)
    if (space >= limit * 0.8 && !/^\p{M}/u.test(rest.slice(space + 1))) {
      pieces.push(rest.slice(0, space));
      rest = rest.slice(space + 1);
      continue;
    }
    let cut = 0;
    // (Looked for in the start of what is left, not all of it: a description can be very long.
    // All of it only where one letter with its marks runs past that start.)
    let characters = wholeCharacters(rest.slice(0, limit * 4));
    if ((characters[0]?.length ?? 0) > limit && rest.length > limit * 4) characters = wholeCharacters(rest);
    for (const character of characters) {
      // One "character" longer than a whole piece (letters piled with marks) is a piece of its own.
      if (cut + character.length > limit) { if (cut === 0) cut = character.length; break; }
      cut += character.length;
    }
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
    const text = printableText(entry.text);
    // (Half as many of the wider characters: see `roomFor`.)
    return textInPieces(text, Math.floor(longestCell(column, roomy) / (roomFor(text) > text.length ? 2 : 1)));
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
 * row after it; it can be told to start a page.
 *
 * Nearly always that is done while pdfmake lays the report out (see
 * `pageBreakBefore` in `buildReportPdf`). The exception is a heading so long
 * that it is printed in more than one row: it cannot be moved there, so the
 * report is laid out more than once (see `reportBytes` in ./generate). Each
 * layout names, through `stranded`, the headings of that kind it left at the
 * foot of a page, and the next is built with the first of them in `startPage`.
 */
export interface GroupHeadingBreaks {
  /** Keys of the group headings that start a page. */
  startPage?: ReadonlySet<string>;
  /** Called during layout with the key of each group heading left at the foot of a page that could not be moved. */
  stranded?: (key: string) => void;
  /** How long, in milliseconds, headings go on being moved during one layout. For tests. */
  moveForMs?: number;
}

/**
 * How long group headings go on being moved to the next page during one
 * layout. Each move lays the report out again, and nothing else can happen in
 * the app meanwhile. A year of expenses needs a handful of moves and well
 * under a second; this stops only a report of many thousands of lines, with a
 * heading at nearly every page turn, from holding the app for minutes. Past
 * it the PDF is given as it stands: complete, with the headings further on
 * possibly last on a page.
 */
const MOVE_HEADINGS_FOR_MS = 45_000;

function tableNode(
  table: ReportTable,
  where = '',
  breaks: GroupHeadingBreaks = {},
  openings: Map<string, string> = new Map(),
): Record<string, unknown> {
  const roomy = isRoomy(table);
  const header = table.showHeader
    ? [table.columns.map((column) => ({
        text: printableText(column.header),
        style: 'th',
        ...(column.align === 'right' ? { alignment: 'right' } : {}),
        ...(roomy && staysOnOneLine(printableText(column.header), column) ? { noWrap: true } : {}),
      }))]
    : [];
  const body: Array<Array<Record<string, unknown>>> = [...header];
  const continued = new Set<number>();
  const groupsFirst = leadingGroupRows(table);
  let openingRows = 0; // the rows kept with the column headings: any group headings and the first row under them
  let openingText = 0; // the characters in those rows
  let openingHeadingSplit = false; // one of those group headings runs to more than one row
  /** Group headings further down the table: the body rows each starts and ends on, the row it heads, and its key. */
  const groupHeadings: Array<{ startsAt: number; endsAt: number; heads: number; key: string }> = [];
  /** Where each of the table's rows starts in the body. */
  const startsAt: number[] = [];
  table.rows.forEach((reportRow, rowIndex) => {
    const parts = splitLongRow(reportRow, table, roomy);
    startsAt.push(body.length);
    parts.forEach((part, index) => {
      if (index > 0) continued.add(body.length);
      const cells = bodyRow(part, table, roomy) as Array<Record<string, unknown>>;
      const heads = index === 0 && rowIndex > groupsFirst ? rowKeptWith(table, rowIndex) : undefined;
      if (heads !== undefined) {
        const key = `${where}:${rowIndex}`;
        if (breaks.startPage?.has(key)) {
          // Every cell of the row (pdfmake moves a row to the next page cell by cell), though not
          // the placeholders under a spanning cell.
          for (const cell of cells) if (typeof cell.text === 'string') cell.pageBreak = 'before';
        } else {
          groupHeadings.push({ startsAt: body.length, endsAt: body.length + parts.length - 1, heads, key });
        }
      }
      body.push(cells);
      if (rowIndex < groupsFirst || (rowIndex === groupsFirst && index === 0)) {
        openingRows += 1;
        // (As printed: pasted runs of white space are closed up.)
        openingText += part.cells.reduce((length, entry) => length + roomFor(printableText(entry.text)), 0);
        if (rowIndex < groupsFirst && parts.length > 1) openingHeadingSplit = true;
      }
    });
  });
  // Kept together, those rows must fit on a page between them, or pdfmake leaves the last of
  // them out of the PDF. Ordinarily they do with room to spare: each is one printed row, and a
  // long first expense counts only for the row it starts in (the rest of it follows in rows of
  // its own). With a group heading that itself runs to several rows (a type named in a
  // paragraph), or a great deal of text in all, only the first row is kept with the column headings.
  if (openingHeadingSplit || openingText > MOST_OPENING_TEXT) openingRows = 1;
  // For `pageBreakBefore` (see `buildReportPdf`): each such group heading is tied to the row under it.
  for (const heading of groupHeadings) {
    const under = named(body[startsAt[heading.heads]], `${where}/${startsAt[heading.heads]}`);
    const cell = under && named(body[heading.endsAt], `${where}/${heading.endsAt}`) ? firstPrinting(body[heading.endsAt]) : undefined;
    if (!cell) continue;
    cell.style = [GROUP_HEADING + heading.key, ROW_UNDER + under];
    // A heading printed in one row can be moved to the next page during layout: where to find it.
    if (heading.startsAt === heading.endsAt) cell.style = [...(cell.style as string[]), ROW_AT + where + ROW_AT_SEPARATOR + heading.startsAt];
  }
  // ...and the section heading over this table, to the first of its rows.
  const opening = named(body[header.length], `${where}/${header.length}`);
  if (opening) openings.set(where, opening);
  const node = {
    // (A mark for `pageBreakBefore`: which table this is.)
    style: TABLE_AT + where,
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

/*
 * Marks for `pageBreakBefore`. pdfmake hands that function a node's `id` and `style` and little
 * else, so the marks travel as style names; they name no real style and change nothing about how
 * a cell looks.
 */
/**
 * On a row inside a table that must share a page with a later one (a group heading, or the row
 * before the closing total): its key (the table's place in the report, and the row).
 */
const GROUP_HEADING = 'group ';
/** On any heading: the `id` of the first row under it. */
const ROW_UNDER = 'row-under ';
/** On a table: its place in the report. */
const TABLE_AT = 'table ';
/** With `GROUP_HEADING`, on a row printed as a single row: its table's place, and its position in that table's body. */
const ROW_AT = 'row-at ';
const ROW_AT_SEPARATOR = '/';

/** The cells of one row of a table as pdfmake lays it out. */
type LaidOutRow = Array<{ text?: unknown; pageBreak?: string; _span?: unknown } | null | undefined>;

/** The first cell of a row that prints something: pdfmake tells `pageBreakBefore` about no others. */
function firstPrinting(row: Array<Record<string, unknown>> | undefined): Record<string, unknown> | undefined {
  return row?.find((cell) => typeof cell.text === 'string' && cell.text !== '');
}

/**
 * Give a row a name (an `id` on its first printing cell) and return it; undefined when there is
 * no such row or nothing in it prints. A named node is the one kind pdfmake reports on the page
 * it finally lands on: for any other row that was carried to the next page, it reports the page
 * the row was first tried on.
 */
function named(row: Array<Record<string, unknown>> | undefined, name: string): string | undefined {
  const cell = firstPrinting(row);
  if (!cell) return undefined;
  if (typeof cell.id !== 'string') cell.id = `row ${name}`;
  return cell.id as string;
}

function marksOf(style: unknown): string[] {
  return (Array.isArray(style) ? style : [style]).filter((entry): entry is string => typeof entry === 'string');
}

/**
 * The row a group heading must not be parted from: the first expense (or indented line) under
 * it. Undefined for a row that is not such a heading: not a group row; or the second of two
 * headings in a row, which goes where the first goes; or a heading with nothing of its own
 * under it (a section with no expenses, shown as a line with its $0.00), which is a line like
 * any other and can end a page.
 */
function rowHeadedBy(table: ReportTable, rowIndex: number): number | undefined {
  if (table.rows[rowIndex].kind !== 'group' || table.rows[rowIndex - 1]?.kind === 'group') return undefined;
  let under = rowIndex + 1;
  while (table.rows[under]?.kind === 'group') under += 1;
  const kind = table.rows[under]?.kind;
  return kind === 'normal' || kind === 'indent' ? under : undefined;
}

/**
 * The later row that a row must share a page with, if any:
 * - for a group heading, the first expense under it, or, when that expense is the only one and
 *   the table's closing total follows, the total;
 * - for the row just before the table's closing total, that total, so that a total is never the
 *   only line on its page. (Unless that row is the single expense under a heading: the heading
 *   is then tied to the total, and brings the expense with it.)
 */
function rowKeptWith(table: ReportTable, rowIndex: number): number | undefined {
  const last = table.rows.length - 1;
  const closes = (index: number) => index === last && (table.rows[index].kind === 'total' || table.rows[index].kind === 'subtotal');
  const heads = rowHeadedBy(table, rowIndex);
  if (heads !== undefined) return closes(heads + 1) ? heads + 1 : heads;
  if (!closes(rowIndex + 1)) return undefined;
  const underAHeading = table.rows[rowIndex].kind !== 'group' && table.rows[rowIndex - 1]?.kind === 'group';
  return underAHeading ? undefined : rowIndex + 1;
}

/** How many rows open a table as group headings ("Fuel", "Office supplies") before its first ordinary row. */
function leadingGroupRows(table: ReportTable): number {
  const first = table.rows.findIndex((reportRow) => reportRow.kind !== 'group');
  return first === -1 ? table.rows.length : first;
}

function headingNode(text: string, firstRowUnder: string | undefined): Record<string, unknown> {
  return {
    text: printableText(text),
    // The second name is a mark for `pageBreakBefore`: the first row of the table this heading stands over.
    style: firstRowUnder ? ['sectionHead', ROW_UNDER + firstRowUnder] : 'sectionHead',
    margin: [0, 16, 0, 4],
  };
}

/** The blocks of one sheet. Tables first: a heading is marked by what the table under it turned out to hold. */
function blockNodes(blocks: ReportBlock[], pageIndex: number, breaks: GroupHeadingBreaks): Array<Record<string, unknown>> {
  const openings = new Map<string, string>();
  const where = (blockIndex: number) => `${pageIndex}:${blockIndex}`;
  const tableNodes = blocks.map((block, blockIndex) => (
    block.type === 'table' ? tableNode(block, where(blockIndex), breaks, openings) : null
  ));
  return blocks.map((block, blockIndex) => {
    if (block.type === 'heading') return headingNode(block.text, openings.get(where(blockIndex + 1)));
    if (block.type === 'note') return { text: printableText(block.text), style: 'note', margin: [0, 6, 0, 0] };
    return tableNodes[blockIndex] as Record<string, unknown>;
  });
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
    ...blockNodes(page.blocks, index, breaks),
  ]);
  /** Each table's rows as pdfmake lays them out, by the table's place in the report. */
  const laidOut = new Map<string, LaidOutRow[]>();
  /** When the first group heading was found at the foot of a page, during this layout. */
  let movingSince: number | undefined;
  return {
    pageSize: 'LETTER',
    pageMargins: [40, 40, 40, 50],
    defaultStyle: { fontSize: 10, color: INK },
    content,
    // A heading is never left at the foot of a page with the rows it heads overleaf.
    //
    // How one is recognised: the heading and the first row under it are on different pages. Both
    // are named (see `named`), so pdfmake reports each on the page it really ends up on.
    //
    // It is then moved to the next page, and pdfmake lays the report out again from there.
    // - A section heading: returning true is enough.
    // - A group heading inside a table ("Fuel", with its total): every cell of its row has to be
    //   told to start a page. Told only the one cell (which is all returning true does), pdfmake
    //   leaves an empty shaded band where the row was. The row is found in the table as pdfmake
    //   holds it, which it shows this function when it comes to the table itself.
    // - A group heading printed in more than one row is only reported, and the report is built
    //   again with it starting a page (`GroupHeadingBreaks`).
    //
    // "The page it ends up on" is the first page pdfmake lists for it. For a cell of several lines
    // that was carried over, only the first line's page is corrected; the others still give the
    // page first tried, so such a row is listed on both.
    pageBreakBefore: (
      node: { style?: unknown; pageNumbers?: number[]; table?: { body?: LaidOutRow[] } },
      nodes: { getFollowingNodesOnPage(): Array<{ id?: unknown; pageNumbers?: number[] }> },
    ) => {
      const marks = marksOf(node.style);
      const table = marks.find((name) => name.startsWith(TABLE_AT))?.slice(TABLE_AT.length);
      if (table !== undefined && node.table?.body) laidOut.set(table, node.table.body);
      const rowUnder = marks.find((name) => name.startsWith(ROW_UNDER))?.slice(ROW_UNDER.length);
      if (rowUnder === undefined) return false;
      const page = node.pageNumbers?.[0];
      const stranded = !nodes.getFollowingNodesOnPage()
        .some((following) => following.id === rowUnder && following.pageNumbers?.[0] === page);
      if (marks.includes('sectionHead')) return stranded;
      const group = marks.find((name) => name.startsWith(GROUP_HEADING))?.slice(GROUP_HEADING.length);
      if (!stranded || group === undefined) return false;
      movingSince ??= Date.now();
      const at = marks.find((name) => name.startsWith(ROW_AT))?.slice(ROW_AT.length);
      const separator = at?.lastIndexOf(ROW_AT_SEPARATOR) ?? -1;
      const row = at === undefined ? undefined : laidOut.get(at.slice(0, separator))?.[Number(at.slice(separator + 1))];
      if (row && Date.now() - movingSince < (breaks.moveForMs ?? MOVE_HEADINGS_FOR_MS)) {
        // (Not the placeholders under a cell that spans columns.)
        for (const cell of row) if (cell && 'text' in cell && !cell._span) cell.pageBreak = 'before';
        return true;
      }
      // A heading in several rows; or out of time, where a single-row one is left where it is.
      if (!row) breaks.stranded?.(group);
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
