import { describe, expect, test } from 'vitest';
import { cell, row, type ReportDoc } from '../report/reportDoc';
import {
  PDF_REPEAT_GUARD_MS,
  openingAsPdfNote,
  opensPdfToPrint,
  printButtonLabel,
  printLabel,
  printReport,
  printsViaPdf,
  type PrintRoutes,
} from './printReportDoc';

const MAC = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko)';
const LINUX = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Safari/605.1.15';
const WINDOWS = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 Edg/131.0.0.0';

/** Stands in for the report on screen: what it shows can change while a print is under way. */
interface FakePaper { shows: string }
const paper = (shows: string) => ({ shows }) as unknown as HTMLElement;
const shown = (element: HTMLElement) => (element as unknown as FakePaper).shows;

function reportWith(clientName: string): ReportDoc {
  return {
    byline: 'North Star Inspections · prepared 2026-12-13',
    rangeLabel: '2026',
    pages: [{
      title: 'Year-End Report 2026',
      blocks: [{
        type: 'table',
        columns: [{ header: 'Client', width: 'fill' }, { header: 'Total', width: 'fit', align: 'right' }],
        showHeader: true,
        rows: [row('normal', cell(clientName), cell('$1,130.00'))],
      }],
    }],
  } as unknown as ReportDoc;
}

const report = reportWith('Maple Leaf Motors — Général');
const BYTES = new Uint8Array([0x25, 0x50, 0x44, 0x46]);

function routes(overrides: Partial<PrintRoutes> = {}): { routes: PrintRoutes; calls: string[] } {
  const calls: string[] = [];
  return {
    calls,
    routes: {
      viaPdf: () => true,
      snapshot: (element) => paper(shown(element)),
      pdfBytes: async (doc) => {
        calls.push(`pdf of ${doc.rangeLabel}`);
        return BYTES;
      },
      openPdf: async (bytes, fileName) => {
        calls.push(`open ${fileName} (${bytes.length} bytes)`);
      },
      printElement: async (printed) => {
        calls.push(`print ${shown(printed)}`);
      },
      painted: async () => {},
      ...overrides,
    },
  };
}

const job = (element = paper('2026 full detail')) => ({ element, report, fileName: 'Year-End-Report-2026.pdf' });

describe('printing a report', () => {
  test('on a Mac the report is printed from its PDF, in the print dialog, and the app’s own print is not used', async () => {
    const { routes: mac, calls } = routes({
      openPdf: async (bytes, fileName) => { calls.push(`print dialog for ${fileName} (${bytes.length} bytes)`); return 'dialog'; },
    });
    expect(await printReport(job(), mac)).toBe('dialog');
    expect(calls).toEqual(['pdf of 2026', 'print dialog for Year-End-Report-2026.pdf (4 bytes)']);
  });

  test('where there is no such dialog the PDF is opened in the PDF viewer', async () => {
    const { routes: linux, calls } = routes({
      openPdf: async (bytes, fileName) => { calls.push(`open ${fileName} (${bytes.length} bytes)`); return 'viewer'; },
    });
    expect(await printReport(job(), linux)).toBe('pdf');
    expect(calls).toEqual(['pdf of 2026', 'open Year-End-Report-2026.pdf (4 bytes)']);
    // (An answer from an older build of the app's native side, which said nothing.)
    expect(await printReport(job(), routes().routes)).toBe('pdf');
  });

  test('the page is told the PDF is on its way before the PDF is made', async () => {
    const order: string[] = [];
    const { routes: mac } = routes({
      pdfBytes: async () => { order.push('pdf made'); return BYTES; },
    });
    await printReport({ ...job(), openingAsPdf: () => order.push('told') }, mac);
    expect(order).toEqual(['told', 'pdf made']);
  });

  test('on Windows the report is printed straight from the app and no PDF is announced', async () => {
    const { routes: windows, calls } = routes({ viaPdf: () => false });
    let told = false;
    expect(await printReport({ ...job(), openingAsPdf: () => { told = true; } }, windows)).toBe('webview');
    expect(calls).toEqual(['print 2026 full detail']);
    expect(told).toBe(false);
  });

  test('a PDF that cannot be made is printed from the app instead', async () => {
    const { routes: broken, calls } = routes({
      pdfBytes: async () => { throw new Error('out of memory'); },
    });
    expect(await printReport(job(), broken)).toBe('webview');
    expect(calls).toEqual(['print 2026 full detail']);
  });

  test('a PDF that cannot be opened is printed from the app instead', async () => {
    const { routes: noViewer, calls } = routes({
      openPdf: async () => { throw new Error('no application is set to open PDFs'); },
    });
    expect(await printReport(job(), noViewer)).toBe('webview');
    expect(calls).toEqual(['pdf of 2026', 'print 2026 full detail']);
  });

  test('if the page changes while the PDF is being made, the fallback still prints the report that was asked for', async () => {
    const onScreen = paper('2026 full detail');
    const { routes: noViewer, calls } = routes({
      pdfBytes: async () => {
        // The person picks another year while the PDF is being prepared.
        (onScreen as unknown as FakePaper).shows = '2025 summary only';
        return BYTES;
      },
      openPdf: async () => { throw new Error('no viewer'); },
    });
    expect(await printReport(job(onScreen), noViewer)).toBe('webview');
    expect(calls).toEqual(['print 2026 full detail']);
  });

  test('the note about the PDF viewer is withdrawn, and gone from the screen, before the print window opens', async () => {
    const order: string[] = [];
    const { routes: noViewer } = routes({
      openPdf: async () => { throw new Error('no viewer'); },
      painted: async () => { order.push('screen updated'); },
      printElement: async () => { order.push('print window'); },
    });
    await printReport({ ...job(), openingAsPdf: () => order.push('note shown'), notOpeningAsPdf: () => order.push('note withdrawn') }, noViewer);
    // The print window holds the page still while it is open; the note must not sit under it.
    expect(order).toEqual(['note shown', 'screen updated', 'note withdrawn', 'screen updated', 'print window']);
  });

  test('the note is on the screen before the PDF is made, which can hold a long report\'s page still', async () => {
    const order: string[] = [];
    const { routes: slow } = routes({
      painted: async () => { order.push('screen updated'); },
      pdfBytes: async () => { order.push('PDF made'); return new Uint8Array([37, 80, 68, 70]); },
      openPdf: async () => { order.push('PDF opened'); },
    });
    await printReport({ ...job(), openingAsPdf: () => order.push('note shown') }, slow);
    expect(order).toEqual(['note shown', 'screen updated', 'PDF made', 'PDF opened']);
  });

  test('when the app’s own print is refused as well, the failure is reported', async () => {
    const { routes: nothingWorks } = routes({
      openPdf: async () => { throw new Error('no viewer'); },
      printElement: async () => { throw new Error('printing is not allowed'); },
    });
    await expect(printReport(job(), nothingWorks)).rejects.toThrow('printing is not allowed');
  });
});

describe('which reports print through the PDF viewer', () => {
  test('the Mac app and the Linux build do; the Windows app does not', () => {
    expect(printsViaPdf(MAC, true, report)).toBe(true);
    expect(printsViaPdf(LINUX, true, report)).toBe(true);
    expect(printsViaPdf(WINDOWS, true, report)).toBe(false);
  });

  test('a browser preview of the app never does: it has no way to open a file', () => {
    expect(printsViaPdf(MAC, false, report)).toBe(false);
  });

  test('a report with text the PDF cannot draw is printed from the app, with every character', () => {
    expect(printsViaPdf(MAC, true, reportWith('شركة السيارات'))).toBe(false);
    expect(printsViaPdf(MAC, true, reportWith('מוסך Auto'))).toBe(false);
    expect(printsViaPdf(MAC, true, reportWith('Garage Côté & Fils'))).toBe(true);
  });

  test('Chinese, Japanese and Korean names and emoji are text the PDF can draw', () => {
    expect(printsViaPdf(MAC, true, reportWith('李四 Auto'))).toBe(true);
    expect(printsViaPdf(MAC, true, reportWith('トヨタ 현대'))).toBe(true);
    expect(printsViaPdf(MAC, true, reportWith('Paid in full 👍'))).toBe(true);
  });
});

describe('the note shown while the report is on its way to being printed from its PDF', () => {
  test('on a Mac says it is being got ready: the print dialog follows on the same window', () => {
    expect(openingAsPdfNote(MAC)).toBe('Getting the report ready to print…');
  });

  test('elsewhere says where the PDF opens and how to print it there', () => {
    expect(openingAsPdfNote(LINUX)).toBe('The report opens in your PDF viewer. Choose File > Print there (Ctrl+P).');
  });
});

describe('the Print button’s label', () => {
  test('is plain Print on a Mac, where the print dialog comes up as for any Print', () => {
    expect(printLabel(true, MAC)).toBe('Print');
    expect(printLabel(false, MAC)).toBe('Print');
  });

  test('says so where it opens a PDF in another application', () => {
    expect(printLabel(true, LINUX)).toBe('Open PDF to print');
    expect(printLabel(false, LINUX)).toBe('Print');
    expect(printLabel(false, WINDOWS)).toBe('Print');
  });
});

describe('the Print button', () => {
  test('is plain Print wherever the report is printed from the app itself', () => {
    // These tests run outside the desktop app, where nothing can be opened in a PDF viewer.
    expect(opensPdfToPrint(report)).toBe(false);
    expect(printButtonLabel(report)).toBe('Print');
    expect(printButtonLabel(null)).toBe('Print');
  });

  test('stays unavailable long enough for the PDF viewer to come forward', () => {
    expect(PDF_REPEAT_GUARD_MS).toBeGreaterThanOrEqual(1500);
  });
});
