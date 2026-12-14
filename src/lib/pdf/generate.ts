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
import { withBreakableText } from './breakableText';
import { isTauri } from '@tauri-apps/api/core';

/* eslint-disable @typescript-eslint/no-explicit-any */
// pdfmake 0.3's vfs_fonts module IS the font map (keys are 'Roboto-Regular.ttf' …),
// exposed under `.default` via ESM interop. Assign it as pdfmake's virtual FS.
(pdfMake as any).vfs = (vfsModule as any).default ?? vfsModule;

/** Generate PDF bytes from a pdfmake doc. pdfmake 0.3 returns a Promise (no callback). */
async function docBytes(doc: unknown): Promise<Uint8Array> {
  const buf = await (pdfMake.createPdf(withBreakableText(doc) as TDocumentDefinitions) as any).getBuffer();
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
  return savePdf(async () => ({ bytes: await docBytes(doc), doc }), fileName, subFolder);
}

/**
 * How long, and how many times, a report is laid out again to keep its group headings off the
 * foot of a page. Each layout fixes the first heading left there. A year's expenses need one to
 * three; a list of well over a thousand, with a heading at nearly every page turn, can need
 * dozens. Past the limit the PDF is given as it stands: complete, with a heading or two possibly
 * last on a page, rather than keep the person waiting.
 */
const MOST_REPORT_LAYOUTS = 24;
const MOST_REPORT_LAYOUT_MS = 4000;

/**
 * A report's PDF. It is laid out until no group heading ("Fuel", with its
 * total) is left as the last row on a page with its expenses overleaf: each
 * layout names the first such heading, and the next starts a page with it
 * (see `GroupHeadingBreaks`). Most reports need one layout; a long one a few.
 */
async function reportBytes(report: ReportDoc): Promise<{ bytes: Uint8Array; doc: unknown }> {
  const startPage = new Set<string>();
  const started = Date.now();
  for (let layout = 1; ; layout += 1) {
    let firstStranded: string | null = null;
    const doc = buildReportPdf(report, { startPage, stranded: (key) => { firstStranded ??= key; } });
    const bytes = await docBytes(doc);
    const outOfTime = layout >= MOST_REPORT_LAYOUTS || Date.now() - started >= MOST_REPORT_LAYOUT_MS;
    if (firstStranded === null || outOfTime) return { bytes, doc };
    startPage.add(firstStranded);
  }
}

function saveReportPdf(report: ReportDoc, fileName: string, subFolder: string): Promise<SaveResult> {
  return savePdf(() => reportBytes(report), fileName, subFolder);
}

async function savePdf(
  make: () => Promise<{ bytes: Uint8Array; doc: unknown }>,
  fileName: string,
  subFolder?: string,
): Promise<SaveResult> {
  const { bytes, doc } = await make();
  if (!isTauri()) {
    // A browser preview of the app: use the browser's download.
    try {
      await (pdfMake.createPdf(withBreakableText(doc) as TDocumentDefinitions) as any).download(fileName);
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
  return (await reportBytes(expenseSummaryReport(input))).bytes;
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

/** PDF bytes for any report built on the shared report model (exposed for tests). */
export async function reportPdfBytes(report: ReportDoc): Promise<Uint8Array> {
  return (await reportBytes(report)).bytes;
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
