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

function bodyRow(reportRow: ReportRow, table: ReportTable): unknown[] {
  const bold = reportRow.kind === 'group' || reportRow.kind === 'subtotal' || reportRow.kind === 'total';
  const cells: unknown[] = [];
  reportRow.cells.forEach((entry, index) => {
    const column = table.columns[cells.length];
    const right = (entry.align ?? column?.align) === 'right';
    cells.push({
      text: oneLine(entry.text),
      ...(right ? { alignment: 'right', noWrap: true } : {}),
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
 * Rows are normally kept whole on a page. pdfmake cannot place a row taller
 * than a page that way and leaves it out of the PDF altogether, so a table
 * holding text long enough to risk that lets its rows continue onto the next
 * page instead. Text is laid out as one run of words (see `oneLine`), so its
 * length bounds its height: 600 characters stay well under a page even in the
 * narrowest column and the widest script.
 */
const LONGEST_UNBROKEN_CELL = 600;

/**
 * Cell text as one run of words. Pasted text can carry line breaks (including
 * the Unicode line and paragraph separators), which would make a row many
 * lines tall however few characters it has; the on-screen report collapses
 * them the same way.
 */
function oneLine(text: string): string {
  return text.replace(/\s+/gu, ' ').trim();
}

function hasVeryLongCell(table: ReportTable): boolean {
  return table.rows.some((reportRow) => reportRow.cells.some((entry) => entry.text.length > LONGEST_UNBROKEN_CELL));
}

function tableNode(table: ReportTable): Record<string, unknown> {
  const header = table.showHeader
    ? [table.columns.map((column) => ({
        text: column.header,
        style: 'th',
        ...(column.align === 'right' ? { alignment: 'right' } : {}),
      }))]
    : [];
  const node = {
    table: {
      ...(table.showHeader ? { headerRows: 1 } : {}),
      dontBreakRows: !hasVeryLongCell(table),
      widths: tableWidths(table),
      body: [...header, ...table.rows.map((reportRow) => bodyRow(reportRow, table))],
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
  if (block.type === 'heading') return { text: block.text, style: 'sectionHead', margin: [0, 16, 0, 4] };
  if (block.type === 'note') return { text: block.text, style: 'note', margin: [0, 6, 0, 0] };
  return tableNode(block);
}

/** A pdfmake document for a report: one titled part per sheet, with page numbers. Pure. */
export function buildReportPdf(report: ReportDoc): Record<string, unknown> {
  assertReportDoc(report);
  const content = report.pages.flatMap((page, index) => [
    {
      text: page.title,
      fontSize: 22,
      bold: true,
      color: TEAL,
      ...(index > 0 ? { pageBreak: 'before' } : {}),
    },
    { text: report.byline, color: MUTED, margin: [0, 2, 0, 0] },
    { text: report.rangeLabel, color: MUTED, fontSize: 9, margin: [0, 2, 0, 12] },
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
