import pdfMake from 'pdfmake/build/pdfmake';
import * as vfsModule from 'pdfmake/build/vfs_fonts';
import type { TDocumentDefinitions } from 'pdfmake/interfaces';
import type { FinalizedSnapshot } from '../types';
import type { ExpenseSnapshot } from '../expense/types';
import { buildInvoiceDoc } from './invoiceDoc';
import { buildExpenseDoc } from './expenseDoc';
import { buildSummaryDoc, type SummaryInput } from './yearSummaryDoc';
import { expenseSummaryReport, type ExpenseSummaryInput } from './expenseSummaryDoc';
import type { MileageSnapshot } from '../mileage/types';
import { buildMileageDoc } from './mileageDoc';
import { getInvoiceFolder } from '../stores/prefs';
import type { ReportDoc } from '../report/reportDoc';
import { buildReportPdf } from './reportPdf';
import { errorMessage } from '../ui/errorMessage';
import { printable, provideFonts, type FontRegistry } from './fallbackFonts';
import { isTauri } from '@tauri-apps/api/core';

/* eslint-disable @typescript-eslint/no-explicit-any */
// pdfmake 0.3's vfs_fonts module IS the font map (keys are 'Roboto-Regular.ttf' …),
// exposed under `.default` via ESM interop. Assign it as pdfmake's virtual FS.
(pdfMake as any).vfs = (vfsModule as any).default ?? vfsModule;

/**
 * Generate PDF bytes from a pdfmake doc. pdfmake 0.3 returns a Promise (no callback).
 *
 * Text the main font cannot draw (Chinese, Japanese, Korean, emoji) is set in
 * fonts read from the app's resources when first needed. If they cannot be
 * read the PDF is still made, with boxes for those characters, unless
 * `everyCharacter` is asked for: then it is an error, for a caller that has
 * another way to show the text (see `printReport`).
 */
async function docBytes(doc: unknown, everyCharacter = false): Promise<Uint8Array> {
  let ready = printable(doc);
  if (ready.fonts.length > 0 && !(await provideFonts(pdfMake as unknown as FontRegistry, ready.fonts))) {
    if (everyCharacter) throw new Error('The fonts for this text could not be loaded.');
    ready = printable(doc, true);
  }
  const buf = await (pdfMake.createPdf(ready.doc as TDocumentDefinitions) as any).getBuffer();
  return buf instanceof Uint8Array ? buf : new Uint8Array(buf);
}

export interface SaveResult {
  fileName: string;
  /** Absolute path of the saved file; null when it went through a browser download or was not saved. */
  path: string | null;
  /** True when the file is not in the chosen PDF folder: it went to Downloads instead, or nowhere. */
  fellBack: boolean;
  /** Why the chosen PDF folder could not be used. Set whenever the app had to fall back. */
  problem?: string;
  /** True when the PDF was not saved anywhere. */
  failed?: boolean;
}

/**
 * Save a pdfmake doc into the invoice folder (Downloads by default), optionally
 * inside a subfolder (created if needed) so files stay organized — e.g. invoices
 * filed under `2026-invoices/`.
 *
 * If the chosen folder cannot be written (moved, unplugged, or somewhere the
 * app is not allowed to write) the file goes to Downloads instead and the
 * result says why. If nothing could be written the result is marked `failed`;
 * the caller shows it. The webview's own downloader is only used outside the
 * desktop app: inside it, the Mac webview stalls the whole window on a download.
 */
function savePdfDoc(doc: unknown, fileName: string, subFolder?: string): Promise<SaveResult> {
  return savePdf(() => docBytes(doc), fileName, subFolder);
}

/**
 * How long, and how many times, a report is built again for the sake of a group heading that is
 * printed in more than one row (a type named in a paragraph) and was left at the foot of a page.
 * Past the limit the PDF is given as it stands: complete, with such a heading possibly last on a
 * page, rather than keep the person waiting.
 */
const MOST_REPORT_LAYOUTS = 24;
const MOST_REPORT_LAYOUT_MS = 4000;

/**
 * A report's PDF. No group heading ("Fuel", with its total) is left as the
 * last row on a page with its expenses overleaf. pdfmake sees to that as it
 * lays the report out (see `pageBreakBefore` in ./reportPdf), except for a
 * heading printed in more than one row: each layout names the first such
 * heading left there, and the next starts a page with it (see
 * `GroupHeadingBreaks`). Hardly any report needs a second.
 */
async function reportBytes(report: ReportDoc, everyCharacter = false): Promise<Uint8Array> {
  const startPage = new Set<string>();
  const started = Date.now();
  for (let layout = 1; ; layout += 1) {
    let firstStranded: string | null = null;
    const doc = buildReportPdf(report, { startPage, stranded: (key) => { firstStranded ??= key; } });
    const bytes = await docBytes(doc, everyCharacter);
    const outOfTime = layout >= MOST_REPORT_LAYOUTS || Date.now() - started >= MOST_REPORT_LAYOUT_MS;
    if (firstStranded === null || outOfTime) return bytes;
    startPage.add(firstStranded);
  }
}

function saveReportPdf(report: ReportDoc, fileName: string, subFolder: string): Promise<SaveResult> {
  return savePdf(() => reportBytes(report), fileName, subFolder);
}

async function savePdf(
  make: () => Promise<Uint8Array>,
  fileName: string,
  subFolder?: string,
): Promise<SaveResult> {
  const bytes = await make();
  if (!isTauri()) {
    // A browser preview of the app: use the browser's download.
    try {
      downloadInBrowser(bytes, fileName);
    } catch (error) {
      return { fileName, path: null, fellBack: true, problem: errorMessage(error), failed: true };
    }
    return { fileName, path: null, fellBack: true };
  }

  const [{ downloadDir, join }, { writeFile, mkdir }] = await Promise.all([
    import('@tauri-apps/api/path'),
    import('@tauri-apps/plugin-fs'),
  ]);
  const writeUnder = async (base: string): Promise<string> => {
    const dir = subFolder ? await join(base, subFolder) : base;
    if (subFolder) {
      // Only the subfolder itself, never the folders above it: if the chosen
      // folder has been moved or renamed it must not be quietly recreated,
      // leaving PDFs where nobody will look. The write below then fails and
      // the file goes to Downloads with a message instead.
      try { await mkdir(dir); } catch { /* already exists, or `base` is gone */ }
    }
    const path = await join(dir, fileName);
    await writeFile(path, bytes);
    return path;
  };

  // The chosen folder first. Downloads is looked up only when it is needed, so a
  // Downloads folder that cannot be found never gets in the way of a folder that works.
  const chosen = getInvoiceFolder();
  let problem = '';
  if (chosen) {
    try {
      return { fileName, path: await writeUnder(chosen), fellBack: false };
    } catch (error) {
      problem = errorMessage(error);
    }
  }
  try {
    const path = await writeUnder(await downloadDir());
    return chosen ? { fileName, path, fellBack: true, problem } : { fileName, path, fellBack: false };
  } catch (error) {
    return { fileName, path: null, fellBack: true, problem: problem || errorMessage(error), failed: true };
  }
}

function downloadInBrowser(bytes: Uint8Array, fileName: string): void {
  const url = URL.createObjectURL(new Blob([bytes as BlobPart], { type: 'application/pdf' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = fileName;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

/** Invoice PDF bytes (exposed for tests). */
export function invoicePdfBytes(snap: FinalizedSnapshot): Promise<Uint8Array> {
  return docBytes(buildInvoiceDoc(snap));
}

/** Expense report PDF bytes (exposed for tests and visual verification). */
export function expensePdfBytes(snapshot: ExpenseSnapshot): Promise<Uint8Array> {
  return docBytes(buildExpenseDoc(snapshot));
}

/** Car mileage report PDF bytes (exposed for tests). */
export function mileagePdfBytes(snapshot: MileageSnapshot): Promise<Uint8Array> {
  return docBytes(buildMileageDoc(snapshot));
}

/** Tax-summary PDF bytes (exposed for tests). */
export function summaryPdfBytes(input: SummaryInput): Promise<Uint8Array> {
  return docBytes(buildSummaryDoc(input));
}

/** Expense-history summary PDF bytes (exposed for tests). */
export async function expenseSummaryPdfBytes(input: ExpenseSummaryInput): Promise<Uint8Array> {
  return reportBytes(expenseSummaryReport(input));
}

export function saveInvoicePdf(snap: FinalizedSnapshot): Promise<SaveResult> {
  return savePdfDoc(buildInvoiceDoc(snap), `Invoice-${snap.invoiceNumber}.pdf`, `${snap.year}-invoices`);
}

export function saveExpensePdf(snapshot: ExpenseSnapshot): Promise<SaveResult> {
  return savePdfDoc(
    buildExpenseDoc(snapshot),
    `Expense-Report-${snapshot.reportNumber}.pdf`,
    `${snapshot.year}-expenses`,
  );
}

export function saveMileagePdf(snapshot: MileageSnapshot): Promise<SaveResult> {
  return savePdfDoc(
    buildMileageDoc(snapshot),
    `Mileage-Report-${snapshot.reportNumber}.pdf`,
    `${snapshot.year}-mileage`,
  );
}

export function saveSummaryPdf(input: SummaryInput, fileName: string): Promise<SaveResult> {
  return savePdfDoc(buildSummaryDoc(input), fileName, 'tax-summaries');
}

export function saveExpenseSummaryPdf(
  input: ExpenseSummaryInput,
  fileName: string,
): Promise<SaveResult> {
  return saveReportPdf(expenseSummaryReport(input), fileName, 'expense-summaries');
}

/**
 * PDF bytes for any report built on the shared report model. With
 * `everyCharacter`, fails rather than give a PDF with boxes in place of text
 * whose font could not be loaded.
 */
export function reportPdfBytes(report: ReportDoc, everyCharacter = false): Promise<Uint8Array> {
  return reportBytes(report, everyCharacter);
}

/** Save the year-end report an accountant receives, filed under `year-end-reports/`. */
export function saveYearEndPdf(report: ReportDoc, year: number): Promise<SaveResult> {
  return saveReportPdf(report, `Year-End-Report-${year}.pdf`, 'year-end-reports');
}

/** Open a saved PDF in the system's default viewer; fall back to a file:// URL
 *  (e.g. the browser) if no default app is registered for the path. */
export async function openPdfPath(path: string): Promise<void> {
  const { openPath, openUrl } = await import('@tauri-apps/plugin-opener');
  try {
    await openPath(path);
  } catch {
    await openUrl(`file://${path}`);
  }
}

/** Reveal a saved PDF in the OS file manager. */
export async function revealPdfPath(path: string): Promise<void> {
  const { revealItemInDir } = await import('@tauri-apps/plugin-opener');
  await revealItemInDir(path);
}
