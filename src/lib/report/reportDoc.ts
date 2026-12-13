/**
 * A printable report described as plain data. The on-screen preview
 * (`ReportPaper.svelte`) and the PDF (`pdf/reportPdf.ts`) both render from this
 * one description, so what is previewed is what is saved and printed.
 */
export interface ReportCell {
  text: string;
  align?: 'right';
  /** Number of columns this cell covers; the row still accounts for every column. */
  colSpan?: number;
}

/**
 * - `normal`: an ordinary line.
 * - `group`: a shaded heading line that carries its group's total.
 * - `indent`: a line that belongs under the group above it.
 * - `subtotal`: a bold line that closes a table or a section of it.
 * - `total`: the bold figure the table exists to show.
 */
export type ReportRowKind = 'normal' | 'group' | 'indent' | 'subtotal' | 'total';

export interface ReportRow {
  kind: ReportRowKind;
  cells: ReportCell[];
}

export interface ReportColumn {
  /** Column heading; ignored when the table hides its header. */
  header: string;
  align?: 'right';
  /** `fill` takes the remaining width, `fit` hugs its content, a number is points. */
  width: 'fill' | 'fit' | number;
}

export interface ReportTable {
  type: 'table';
  columns: ReportColumn[];
  showHeader: boolean;
  rows: ReportRow[];
  /** Draw the table inside an accent box (used for the bottom-line figures). */
  boxed?: boolean;
}

export type ReportBlock =
  | { type: 'heading'; text: string }
  | { type: 'note'; text: string }
  | ReportTable;

/** One titled part of a report. Every part starts on a new sheet. */
export interface ReportPage {
  title: string;
  blocks: ReportBlock[];
}

export interface ReportDoc {
  /** e.g. "North Star Inspections · prepared 2026-12-12". */
  byline: string;
  rangeLabel: string;
  pages: ReportPage[];
}

export const cell = (text: string): ReportCell => ({ text });
export const amountCell = (text: string): ReportCell => ({ text, align: 'right' });
export const row = (kind: ReportRowKind, ...cells: ReportCell[]): ReportRow => ({ kind, cells });

/** A two-column label/figure table with no header row. */
export function figuresTable(rows: ReportRow[], boxed = false): ReportTable {
  return {
    type: 'table',
    columns: [{ header: '', width: 'fill' }, { header: '', width: 'fit', align: 'right' }],
    showHeader: false,
    rows,
    ...(boxed ? { boxed: true } : {}),
  };
}

/** Columns a row covers, counting spans. Every row of a table must equal its column count. */
export function reportRowWidth(reportRow: ReportRow): number {
  return reportRow.cells.reduce((width, entry) => width + (entry.colSpan ?? 1), 0);
}

/** Throws when a table row does not line up with its columns, which would misprint money. */
export function assertReportDoc(doc: ReportDoc): ReportDoc {
  for (const page of doc.pages) {
    for (const block of page.blocks) {
      if (block.type !== 'table') continue;
      for (const reportRow of block.rows) {
        if (reportRowWidth(reportRow) !== block.columns.length) {
          throw new Error(`Report "${page.title}" has a row that does not match its table's columns.`);
        }
      }
    }
  }
  return doc;
}
