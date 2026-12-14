import type { ReportBlock, ReportDoc, ReportRow, ReportTable } from '../report/reportDoc';
import { assertReportDoc } from '../report/reportDoc';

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
      ...(right || (roomy && staysOnOneLine(text, column, entry.colSpan)) ? { noWrap: true } : {}),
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
 * Rows are normally kept whole on a page. pdfmake cannot place a row taller
 * than a page that way and leaves it out of the PDF altogether, while its
 * amount stays in the totals. So a table holding text long enough to risk that
 * lets its rows continue onto the next page instead. Text is laid out as one
 * run of words that can always wrap (see `printableText` and
 * `withBreakableText`), so its length bounds its height: 300 characters stay
 * under half a page even in a column only twelve characters wide.
 *
 * In a roomy table (see `isRoomy`) the column that takes the space left over
 * is at least a quarter of the page wide. Even set in the widest letters, one
 * word to a line, 450 characters there stay under a page, so an ordinary long
 * description does not cost the whole table its unbroken rows.
 */
const LONGEST_UNBROKEN_CELL = 300;
const LONGEST_UNBROKEN_ROOMY_CELL = 450;

function hasVeryLongCell(table: ReportTable, roomy: boolean): boolean {
  return table.rows.some((reportRow) => {
    let columnIndex = 0;
    return reportRow.cells.some((entry) => {
      const wide = roomy && table.columns[columnIndex]?.width === 'fill' && (entry.colSpan ?? 1) === 1;
      columnIndex += entry.colSpan ?? 1;
      return printableText(entry.text).length > (wide ? LONGEST_UNBROKEN_ROOMY_CELL : LONGEST_UNBROKEN_CELL);
    });
  });
}

function tableNode(table: ReportTable): Record<string, unknown> {
  const roomy = isRoomy(table);
  const header = table.showHeader
    ? [table.columns.map((column) => ({
        text: printableText(column.header),
        style: 'th',
        ...(column.align === 'right' ? { alignment: 'right' } : {}),
        ...(roomy && staysOnOneLine(printableText(column.header), column) ? { noWrap: true } : {}),
      }))]
    : [];
  const node = {
    table: {
      ...(table.showHeader ? { headerRows: 1 } : {}),
      dontBreakRows: !hasVeryLongCell(table, roomy),
      widths: tableWidths(table),
      body: [...header, ...table.rows.map((reportRow) => bodyRow(reportRow, table, roomy))],
    },
    layout: table.boxed ? 'noBorders' : 'lightHorizontalLines',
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

function blockNode(block: ReportBlock): Record<string, unknown> {
  if (block.type === 'heading') return { text: printableText(block.text), style: 'sectionHead', margin: [0, 16, 0, 4] };
  if (block.type === 'note') return { text: printableText(block.text), style: 'note', margin: [0, 6, 0, 0] };
  return tableNode(block);
}

/** A pdfmake document for a report: one titled part per sheet, with page numbers. Pure. */
export function buildReportPdf(report: ReportDoc): Record<string, unknown> {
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
    ...page.blocks.map(blockNode),
  ]);
  return {
    pageSize: 'LETTER',
    pageMargins: [40, 40, 40, 50],
    defaultStyle: { fontSize: 10, color: INK },
    content,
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
