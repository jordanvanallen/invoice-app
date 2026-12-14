import { describe, expect, test } from 'vitest';
import type { ReportDoc } from '../report/reportDoc';
import { openedAsPdfNote, printReport, printsViaPdf, type PrintRoutes } from './printReportDoc';

const MAC = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko)';
const LINUX = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Safari/605.1.15';
const WINDOWS = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 Edg/131.0.0.0';

const report = { title: 'Year-End Report 2026' } as unknown as ReportDoc;
const element = { tagName: 'ARTICLE' } as unknown as HTMLElement;
const job = { element, report, fileName: 'Year-End-Report-2026.pdf' };
const BYTES = new Uint8Array([0x25, 0x50, 0x44, 0x46]);

function routes(overrides: Partial<PrintRoutes> = {}): { routes: PrintRoutes; calls: string[] } {
  const calls: string[] = [];
  return {
    calls,
    routes: {
      viaPdf: () => true,
      pdfBytes: async (doc) => {
        calls.push(`pdf of ${(doc as unknown as { title: string }).title}`);
        return BYTES;
      },
      openPdf: async (bytes, fileName) => {
        calls.push(`open ${fileName} (${bytes.length} bytes)`);
      },
      printElement: async (printed) => {
        calls.push(`print ${(printed as unknown as { tagName: string }).tagName}`);
      },
      ...overrides,
    },
  };
}

describe('printing a report', () => {
  test('on a Mac the report opens as its PDF and the app’s own print is not used', async () => {
    const { routes: mac, calls } = routes();
    expect(await printReport(job, mac)).toBe('pdf');
    expect(calls).toEqual(['pdf of Year-End Report 2026', 'open Year-End-Report-2026.pdf (4 bytes)']);
  });

  test('on Windows the report is printed straight from the app', async () => {
    const { routes: windows, calls } = routes({ viaPdf: () => false });
    expect(await printReport(job, windows)).toBe('webview');
    expect(calls).toEqual(['print ARTICLE']);
  });

  test('a PDF that cannot be made is printed from the app instead', async () => {
    const { routes: broken, calls } = routes({
      pdfBytes: async () => { throw new Error('out of memory'); },
    });
    expect(await printReport(job, broken)).toBe('webview');
    expect(calls).toEqual(['print ARTICLE']);
  });

  test('a PDF that cannot be opened is printed from the app instead', async () => {
    const { routes: noViewer, calls } = routes({
      openPdf: async () => { throw new Error('no application is set to open PDFs'); },
    });
    expect(await printReport(job, noViewer)).toBe('webview');
    expect(calls).toEqual(['pdf of Year-End Report 2026', 'print ARTICLE']);
  });

  test('when the app’s own print is refused as well, the failure is reported', async () => {
    const { routes: nothingWorks } = routes({
      openPdf: async () => { throw new Error('no viewer'); },
      printElement: async () => { throw new Error('printing is not allowed'); },
    });
    await expect(printReport(job, nothingWorks)).rejects.toThrow('printing is not allowed');
  });
});

describe('which apps print through the PDF viewer', () => {
  test('the Mac app and the Linux build do; the Windows app does not', () => {
    expect(printsViaPdf(MAC, true)).toBe(true);
    expect(printsViaPdf(LINUX, true)).toBe(true);
    expect(printsViaPdf(WINDOWS, true)).toBe(false);
  });

  test('a browser preview of the app never does: it has no way to open a file', () => {
    expect(printsViaPdf(MAC, false)).toBe(false);
  });
});

describe('the note shown once the PDF has opened', () => {
  test('names the shortcut for the computer it is on', () => {
    expect(openedAsPdfNote(MAC)).toBe(
      'The report opened as a PDF, ready to print. Press Command-P in that window to print it.',
    );
    expect(openedAsPdfNote(LINUX)).toContain('Press Ctrl+P in that window');
  });
});
