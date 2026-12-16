import { invoke, isTauri } from '@tauri-apps/api/core';
import { pdfFontCovers } from '../pdf/fontCoverage';
import type { ReportDoc } from '../report/reportDoc';
import { isWebKitEngine, printElement } from './printReport';

/**
 * How a report reached the printer:
 * - `dialog`: its PDF in the Mac's print dialog, on the app's own window;
 * - `pdf`: its PDF opened in the PDF viewer, to be printed from there;
 * - `webview`: straight from the app, as the page shows it.
 */
export type PrintedAs = 'dialog' | 'pdf' | 'webview';

export interface PrintJob {
  /** The report on screen, printed as it is when the PDF route is not used. */
  element: HTMLElement;
  /** The same report, as the model its PDF is built from. */
  report: ReportDoc;
  /** The PDF's file name, shown as the viewer's window title. */
  fileName: string;
  /**
   * Called at once, before anything is awaited, when the report is going to be
   * printed from its PDF: the moment to say so (see `openingAsPdfNote`), while
   * the app still has the person's attention.
   */
  openingAsPdf?: () => void;
  /**
   * Called when the PDF could not be made or shown after all, before the app's
   * own print window (which holds the page until it is closed) takes over.
   */
  notOpeningAsPdf?: () => void;
}

export interface PrintRoutes {
  /** Whether this report should be printed through the PDF viewer. */
  viaPdf(report: ReportDoc): boolean;
  /** A copy of the report on screen as it is right now. */
  snapshot(element: HTMLElement): HTMLElement;
  pdfBytes(report: ReportDoc): Promise<Uint8Array>;
  /**
   * Send the PDF to be printed, and say how it went: `dialog` when the Mac's
   * print dialog was shown for it, anything else when it was opened in the
   * system's PDF viewer.
   */
  openPdf(bytes: Uint8Array, fileName: string): Promise<unknown>;
  printElement(element: HTMLElement): Promise<void>;
  /** Resolves once what the page has just changed is on screen. */
  painted(): Promise<void>;
}

/**
 * The Mac app (and the Linux build, which shares its engine). Its webview does
 * not repeat a table's column headings on the pages a long table continues
 * onto; the generated PDF does, so that is what is printed. The Windows
 * webview repeats them itself.
 *
 * Not for a report with text the PDF's fonts cannot draw (Arabic, Hebrew,
 * Thai and so on; Chinese, Japanese, Korean and emoji they can): the app's
 * own print shows every character, so that report is printed from the app,
 * complete, without the repeated headings.
 */
export function printsViaPdf(userAgent: string, insideApp: boolean, report: ReportDoc): boolean {
  return insideApp && isWebKitEngine(userAgent) && pdfFontCovers(reportText(report));
}

/** Every piece of text in a report, in one string. */
function reportText(report: ReportDoc): string {
  const pieces: string[] = [];
  const collect = (value: unknown): void => {
    if (typeof value === 'string') pieces.push(value);
    else if (Array.isArray(value)) value.forEach(collect);
    else if (value && typeof value === 'object') Object.values(value).forEach(collect);
  };
  collect(report);
  return pieces.join('\n');
}

/** The longest the page is waited on to paint. */
const PAINT_WAIT_MS = 150;

const appRoutes: PrintRoutes = {
  viaPdf: (report) => printsViaPdf(navigator.userAgent, isTauri(), report),
  snapshot: (element) => element.cloneNode(true) as HTMLElement,
  // Loaded when first needed: the PDF builder is large and most visits never print.
  // (Every character or nothing: without its fonts the report is printed from the app instead.)
  pdfBytes: async (report) => (await import('../pdf/generate')).reportPdfBytes(report, true),
  // The PDF travels as the request's body, not as a list of numbers: a long report is megabytes.
  openPdf: (bytes, fileName) => invoke('open_pdf_for_printing', bytes, { headers: { 'file-name': fileName } }),
  printElement: (element) => printElement(element),
  painted: () => new Promise((resolve) => {
    if (typeof requestAnimationFrame === 'undefined') { resolve(); return; }
    requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
    // (A window that is hidden paints nothing: do not wait on it.)
    setTimeout(resolve, PAINT_WAIT_MS);
  }),
};

/**
 * Print a report. On a Mac it is printed from its PDF, with every page of a
 * long table under its column headings: the Mac's print dialog opens on the
 * app's window with the PDF in it. (On the Linux build the PDF is opened in
 * the PDF viewer, to be printed from there.) If the PDF cannot be made or
 * shown, the report is printed from the app instead rather than not at all.
 *
 * Either way what is printed is the report as it was when Print was pressed,
 * whatever the page shows by the time the PDF has been made.
 *
 * Says which way it went, so the page can tell the person where to look.
 */
export async function printReport(job: PrintJob, routes: PrintRoutes = appRoutes): Promise<PrintedAs> {
  if (!routes.viaPdf(job.report)) {
    await routes.printElement(job.element);
    return 'webview';
  }
  const asAsked = routes.snapshot(job.element);
  job.openingAsPdf?.();
  try {
    // Making a long report's PDF holds the page still for a moment: let the note show first.
    await routes.painted();
    const sent = await routes.openPdf(await routes.pdfBytes(job.report), job.fileName);
    return sent === 'dialog' ? 'dialog' : 'pdf';
  } catch {
    // Fall through to the app's own print.
  }
  job.notOpeningAsPdf?.();
  // The print window holds the page still while it is open: let the note go from the screen first.
  await routes.painted();
  await routes.printElement(asAsked);
  return 'webview';
}

/** Whether this is the Mac app, where the print dialog is shown for the PDF. */
function onAMac(userAgent: string): boolean {
  return /Macintosh|Mac OS X/.test(userAgent);
}

/**
 * What to tell the person while a report is on its way to being printed from
 * its PDF. On a Mac the print dialog follows on this window, and the page
 * takes the note away again when it does. Elsewhere the PDF opens in another
 * application, and the note says where to look: true before it opens and after.
 */
export function openingAsPdfNote(userAgent: string): string {
  if (onAMac(userAgent)) return 'Getting the report ready to print…';
  return 'The report opens in your PDF viewer. Choose File > Print there (Ctrl+P).';
}

/** Whether Print, in this app and for this report, is done from the report's PDF. */
export function opensPdfToPrint(report: ReportDoc | null | undefined): boolean {
  return !!report && typeof navigator !== 'undefined' && appRoutes.viaPdf(report);
}

/**
 * The Print button's label. It says so when what it does is open a PDF in
 * another application; on a Mac the print dialog comes up as for any Print.
 */
export function printLabel(fromItsPdf: boolean, userAgent: string): string {
  return fromItsPdf && !onAMac(userAgent) ? 'Open PDF to print' : 'Print';
}

export function printButtonLabel(report: ReportDoc | null | undefined): string {
  return printLabel(opensPdfToPrint(report), typeof navigator === 'undefined' ? '' : navigator.userAgent);
}

/**
 * How long Print stays unavailable after a PDF has been handed to the viewer.
 * The viewer takes a moment to come forward; a second press in that moment
 * (a double click, Command-P pressed twice) would open the same report again
 * in a second window with the same title.
 */
export const PDF_REPEAT_GUARD_MS = 2500;
