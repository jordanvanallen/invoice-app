import { beforeEach, describe, expect, test, vi } from 'vitest';
import type { MileageSnapshot } from '../mileage/types';

const fsCalls = vi.hoisted(() => ({
  mkdir: [] as Array<[string, unknown]>,
  writes: [] as Array<{ path: string; bytes: Uint8Array }>,
  invoiceFolder: '',
  /** Writes under a folder starting with one of these are refused. */
  refuse: [] as string[],
  /** The Downloads folder cannot be looked up (a redirected folder that is offline). */
  noDownloads: false,
  desktop: true,
}));

vi.mock('@tauri-apps/api/core', () => ({ isTauri: () => fsCalls.desktop }));
vi.mock('@tauri-apps/api/path', () => ({
  downloadDir: async () => {
    if (fsCalls.noDownloads) throw 'the Downloads folder could not be found';
    return '/home/me/Downloads';
  },
  join: async (...parts: string[]) => parts.join('/'),
}));
vi.mock('@tauri-apps/plugin-fs', () => ({
  mkdir: async (path: string, options: unknown) => { fsCalls.mkdir.push([path, options]); },
  writeFile: async (path: string, bytes: Uint8Array) => {
    if (fsCalls.refuse.some((prefix) => path.startsWith(prefix))) throw 'forbidden path: ' + path;
    fsCalls.writes.push({ path, bytes });
  },
}));
vi.mock('../stores/prefs', () => ({ getInvoiceFolder: () => fsCalls.invoiceFolder }));

const { saveMileagePdf } = await import('./generate');

const snapshot = (over: Partial<MileageSnapshot> = {}): MileageSnapshot => ({
  reportNumber: '3-2026', seq: 3, year: 2026, reportDate: '2026-07-15',
  periodStart: '2026-07-01', periodEnd: '2026-07-15', vehicle: 'Ford F-150',
  inspectorName: 'North Star', inspectorAddress: '1 Main', inspectorNumber: 'ON-7', logoDataUrl: '',
  trips: [{
    position: 0, date: '2026-07-02', from: 'Home', to: 'Lot', purpose: 'Inspections',
    startOdometerKm: 0, endOdometerKm: 25, distanceKm: 25,
  }],
  totalKm: 25,
  ...over,
});

describe('saveMileagePdf', () => {
  beforeEach(() => {
    fsCalls.mkdir.length = 0;
    fsCalls.writes.length = 0;
    fsCalls.invoiceFolder = '';
    fsCalls.refuse = [];
    fsCalls.noDownloads = false;
    fsCalls.desktop = true;
  });

  test('saves to Downloads and says why when the chosen PDF folder cannot be written', async () => {
    fsCalls.invoiceFolder = '/home/me/.hidden/pdfs';
    fsCalls.refuse = ['/home/me/.hidden'];

    const result = await saveMileagePdf(snapshot());

    expect(result).toEqual({
      fileName: 'Mileage-Report-3-2026.pdf',
      path: '/home/me/Downloads/2026-mileage/Mileage-Report-3-2026.pdf',
      fellBack: true,
      problem: 'forbidden path: /home/me/.hidden/pdfs/2026-mileage/Mileage-Report-3-2026.pdf',
    });
    expect(fsCalls.writes.map((write) => write.path)).toEqual([result.path]);
  });

  test('a Downloads folder that cannot be found does not get in the way of a PDF folder that works', async () => {
    fsCalls.invoiceFolder = '/data/pdfs';
    fsCalls.noDownloads = true;

    const result = await saveMileagePdf(snapshot());

    expect(result).toEqual({
      fileName: 'Mileage-Report-3-2026.pdf',
      path: '/data/pdfs/2026-mileage/Mileage-Report-3-2026.pdf',
      fellBack: false,
    });
  });

  test('with no PDF folder chosen and no Downloads folder, the save is reported as failed', async () => {
    fsCalls.noDownloads = true;

    const result = await saveMileagePdf(snapshot());

    expect(result).toEqual({
      fileName: 'Mileage-Report-3-2026.pdf',
      path: null,
      fellBack: true,
      problem: 'the Downloads folder could not be found',
      failed: true,
    });
    expect(fsCalls.writes).toHaveLength(0);
  });

  test('reports a failed save instead of handing the file to the webview downloader', async () => {
    fsCalls.refuse = ['/home/me/Downloads'];

    const result = await saveMileagePdf(snapshot());

    expect(result).toEqual({
      fileName: 'Mileage-Report-3-2026.pdf',
      path: null,
      fellBack: true,
      problem: 'forbidden path: /home/me/Downloads/2026-mileage/Mileage-Report-3-2026.pdf',
      failed: true,
    });
    expect(fsCalls.writes).toHaveLength(0);
  });

  test('writes real PDF bytes as Mileage-Report-<number>.pdf inside the <year>-mileage folder', async () => {
    const result = await saveMileagePdf(snapshot());

    expect(result).toEqual({
      fileName: 'Mileage-Report-3-2026.pdf',
      path: '/home/me/Downloads/2026-mileage/Mileage-Report-3-2026.pdf',
      fellBack: false,
    });
    // Only the report folder itself is created, never the folders above it.
    expect(fsCalls.mkdir).toEqual([['/home/me/Downloads/2026-mileage', undefined]]);
    expect(fsCalls.writes).toHaveLength(1);
    const { bytes } = fsCalls.writes[0];
    expect(String.fromCharCode(bytes[0], bytes[1], bytes[2], bytes[3])).toBe('%PDF');
  });

  test('files reports by their frozen numbering year under the chosen PDF folder', async () => {
    fsCalls.invoiceFolder = '/data/pdfs';

    const result = await saveMileagePdf(snapshot({ reportNumber: '1-2027', seq: 1, year: 2027 }));

    expect(result.path).toBe('/data/pdfs/2027-mileage/Mileage-Report-1-2027.pdf');
    expect(fsCalls.writes.map((write) => write.path)).toEqual([result.path]);
  });
});
