import { invoke, isTauri } from '@tauri-apps/api/core';
import type { ReportDoc } from '../report/reportDoc';
import { isWebKitEngine, printElement } from './printReport';

/** How a report reached the printer: as a PDF in the PDF viewer, or straight from the app. */
export type PrintedAs = 'pdf' | 'webview';

export interface PrintJob {
  /** The report on screen, printed as it is when the PDF route is not used. */
  element: HTMLElement;
  /** The same report, as the model its PDF is built from. */
  report: ReportDoc;
  /** The PDF's file name, shown as the viewer's window title. */
  fileName: string;
}

export interface PrintRoutes {
  /** Whether this app should print through the PDF viewer. */
  viaPdf(): boolean;
  pdfBytes(report: ReportDoc): Promise<Uint8Array>;
  /** Write the PDF somewhere temporary and open it in the system's PDF viewer. */
  openPdf(bytes: Uint8Array, fileName: string): Promise<void>;
  printElement(element: HTMLElement): Promise<void>;
}

/**
 * The Mac app (and the Linux build, which shares its engine). Its webview does
 * not repeat a table's column headings on the pages a long table continues
 * onto; the generated PDF does. The Windows webview repeats them itself.
 */
export function printsViaPdf(userAgent: string, insideApp: boolean): boolean {
  return insideApp && isWebKitEngine(userAgent);
}

const appRoutes: PrintRoutes = {
  viaPdf: () => printsViaPdf(navigator.userAgent, isTauri()),
  // Loaded when first needed: the PDF builder is large and most visits never print.
  pdfBytes: async (report) => (await import('../pdf/generate')).reportPdfBytes(report),
  openPdf: (bytes, fileName) => invoke('open_pdf_for_printing', { fileName, bytes: Array.from(bytes) }),
  printElement: (element) => printElement(element),
};

/**
 * Print a report. On a Mac it opens as a PDF in the PDF viewer, to be printed
 * from there with every page of a long table under its column headings. If
 * the PDF cannot be made or opened, the report is printed from the app
 * instead rather than not at all.
 *
 * Says which way it went, so the page can tell the person where to look.
 */
export async function printReport(job: PrintJob, routes: PrintRoutes = appRoutes): Promise<PrintedAs> {
  if (routes.viaPdf()) {
    try {
      await routes.openPdf(await routes.pdfBytes(job.report), job.fileName);
      return 'pdf';
    } catch {
      // Fall through to the app's own print.
    }
  }
  await routes.printElement(job.element);
  return 'webview';
}

/** What to tell the person once the report has opened in the PDF viewer. */
export function openedAsPdfNote(userAgent: string): string {
  const shortcut = /Macintosh|Mac OS X/.test(userAgent) ? 'Command-P' : 'Ctrl+P';
  return `The report opened as a PDF, ready to print. Press ${shortcut} in that window to print it.`;
}
