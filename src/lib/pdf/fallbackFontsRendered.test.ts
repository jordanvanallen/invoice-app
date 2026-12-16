import { beforeEach, describe, expect, test, vi } from 'vitest';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import type { ReportDoc } from '../report/reportDoc';
import { buildExpenseSnapshot } from '../expense/snapshot';
import type { ExpenseSnapshot } from '../expense/types';
import type { Settings } from '../types';
import type { MileageSnapshot } from '../mileage/types';

/**
 * Chinese, Japanese, Korean and emoji in the finished PDFs. The app reads the
 * fonts for them from its resources; here that read is answered from the
 * same files in the repository.
 */
const fontsReadable = vi.hoisted(() => ({ reads: [] as string[] }));
vi.mock('@tauri-apps/plugin-fs', () => ({
  readFile: async (path: string) => {
    fontsReadable.reads.push(path);
    return new Uint8Array(readFileSync(join('src-tauri/resources/fonts', basename(path))));
  },
}));

const settings: Settings = {
  inspectorName: 'Jane Tester', inspectorAddress: '123 Test Street', inspectorNumber: 'ON-42',
  gstHstRegistrationNumber: '', billToName: '', billToAddress: '', registered: false,
  taxRateBp: 0, defaultCompletedFeeCents: 0, defaultNoshowFeeCents: 0,
  paymentEmail: '', footerNotes: '', logoDataUrl: '',
};

function pdftotextAvailable(): boolean {
  try {
    execFileSync('pdftotext', ['-v'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}

function pdfText(bytes: Uint8Array): string {
  const dir = mkdtempSync(join(tmpdir(), 'invoice-font-pdf-'));
  try {
    const file = join(dir, 'report.pdf');
    writeFileSync(file, bytes);
    return execFileSync('pdftotext', ['-raw', file, '-'], { encoding: 'utf8' });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** How far right anything is printed, in points from the left edge of the sheet (612 wide, 40 of margin). */
function rightmostInk(bytes: Uint8Array): number {
  const dir = mkdtempSync(join(tmpdir(), 'invoice-font-pdf-'));
  try {
    const file = join(dir, 'report.pdf');
    writeFileSync(file, bytes);
    const words = execFileSync('pdftotext', ['-bbox', file, '-'], { encoding: 'utf8' });
    return Math.max(...[...words.matchAll(/xMax="([\d.]+)"/g)].map((match) => Number(match[1])));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** The fonts a PDF carries, by the names written in it. */
function fontsIn(bytes: Uint8Array): string[] {
  const source = new TextDecoder('latin1').decode(bytes);
  return [...new Set([...source.matchAll(/\/BaseFont \/[A-Z]+\+([A-Za-z-]+)/g)].map((match) => match[1]))].sort();
}

function report(description: string, client = '北京汽车检测有限公司'): ReportDoc {
  return {
    byline: `${client} · prepared 2026-12-15`,
    rangeLabel: 'Calendar year 2026',
    pages: [{
      title: 'Expenses',
      blocks: [{
        type: 'table',
        showHeader: true,
        columns: [
          { header: 'Date', width: 'fit' }, { header: 'Description', width: 'fill' },
          { header: 'Report', width: 'fit' }, { header: 'Amount', width: 'fit', align: 'right' },
        ],
        rows: [
          { kind: 'group', cells: [{ text: 'Fuel ⛽', colSpan: 3 }, { text: '$371.23', align: 'right' }] },
          { kind: 'normal', cells: [{ text: 'Jun 1, 2026' }, { text: description }, { text: '7-2026' }, { text: '$371.23', align: 'right' }] },
          { kind: 'total', cells: [{ text: 'Total', colSpan: 3 }, { text: '$371.23', align: 'right' }] },
        ],
      }],
    }],
  };
}

beforeEach(() => {
  fontsReadable.reads.length = 0;
});

describe('a PDF with text the main font cannot draw', () => {
  test('carries the fonts that can, read from the app\'s resources', async () => {
    const { reportPdfBytes } = await import('./generate');
    const bytes = await reportPdfBytes(report('東京 → 大阪 トヨタ 현대자동차 👍'));
    expect(fontsIn(bytes)).toEqual(['NotoEmoji-Regular', 'NotoSansCJKsc-Regular', 'Roboto-Medium', 'Roboto-Regular']);
    expect(fontsReadable.reads.sort()).toEqual(['pdf-fonts/NotoEmoji-Regular.ttf', 'pdf-fonts/NotoSansCJKsc-Regular.otf']);

    // The files are large: a second PDF does not read them again.
    await reportPdfBytes(report('再次 👍'));
    expect(fontsReadable.reads).toHaveLength(2);
  });

  test('an ordinary PDF reads no font and carries only the main one', async () => {
    const { reportPdfBytes } = await import('./generate');
    const bytes = await reportPdfBytes(report('Four winter tires', 'North Star Inspections'));
    // (The heading "Fuel ⛽" is in the fixture: take it out for this one.)
    const plain = report('Four winter tires', 'North Star Inspections');
    (plain.pages[0].blocks[0] as { rows: Array<{ cells: Array<{ text: string }> }> }).rows[0].cells[0].text = 'Fuel';
    fontsReadable.reads.length = 0;
    expect(fontsIn(await reportPdfBytes(plain))).toEqual(['Roboto-Medium', 'Roboto-Regular']);
    expect(fontsReadable.reads).toEqual([]);
    expect(bytes.length).toBeGreaterThan(1000);
  });

  test('an invoice, an expense report: every kind of PDF is made the same way', async () => {
    const { expensePdfBytes } = await import('./generate');
    const expense: ExpenseSnapshot = {
      reportNumber: '7-2026', seq: 7, year: 2026, reportDate: '2026-07-15',
      periodStart: '2026-07-01', periodEnd: '2026-07-15',
      inspectorName: '田中 太郎', inspectorAddress: '123 Test Street',
      inspectorNumber: '00000', logoDataUrl: '',
      items: [{ position: 0, date: '2026-07-02', description: 'ガソリン ⛽', amountCents: 5_000 }],
      totalCents: 5_000,
    };
    expect(fontsIn(await expensePdfBytes(expense))).toEqual(expect.arrayContaining(['NotoEmoji-Regular', 'NotoSansCJKsc-Regular']));
  });
});

describe.skipIf(!pdftotextAvailable())('that text in the finished PDF', () => {
  test('reads back as it was typed', async () => {
    const { reportPdfBytes } = await import('./generate');
    const text = pdfText(await reportPdfBytes(report('東京 → 大阪 トヨタ 현대자동차')));
    expect(text).toContain('北京汽车检测有限公司');
    expect(text).toContain('東京 → 大阪 トヨタ 현대자동차');
    expect(text).toMatch(/7-2026\s+\$371\.23/);
  });

  test('is in the footer of every page as well, where a report prints its vehicle', async () => {
    const { mileagePdfBytes } = await import('./generate');
    const mileage: MileageSnapshot = {
      reportNumber: '3-2026', seq: 3, year: 2026, reportDate: '2026-07-31',
      periodStart: '2026-07-01', periodEnd: '2026-07-31', vehicle: 'トヨタ カローラ · ABC 123',
      inspectorName: 'Jane Tester', inspectorAddress: '123 Test Street', inspectorNumber: '00000', logoDataUrl: '',
      trips: Array.from({ length: 70 }, (_, index) => ({
        position: index, date: '2026-07-02', from: 'Office', to: `Site ${index}`, purpose: 'Inspection run',
        startOdometerKm: index * 100, endOdometerKm: index * 100 + 42, distanceKm: 42,
      })),
      totalKm: 70 * 42,
    };
    const pages = pdfText(await mileagePdfBytes(mileage)).split('\f').filter((page) => page.trim() !== '');
    expect(pages.length).toBeGreaterThan(1);
    for (const page of pages) expect(page).toMatch(/Mileage report #3-2026 · トヨタ カローラ · ABC 123/);
  });

  test.each([
    ['a run of ticked boxes', '☑'.repeat(10), '☑'],
    ['a long run of ticked boxes', '☑'.repeat(60), '☑'],
    ['symbols from two fonts, turn about', '☑★'.repeat(12), '★'],
    ['letters and symbols, turn about', 'a☑b★'.repeat(8), '☑'],
    ['arrows between place names', 'Toronto→Ottawa→Montréal→Québec→Halifax→Moncton', '→'],
    ['symbols run into Chinese', `${'✓'.repeat(9)}北京汽车检测有限公司${'★'.repeat(9)}`, '✓'],
    ['letters in boxes', '🅰️'.repeat(10), '🅰'],
    ['a long run of letters in boxes', '🅰️🅱️'.repeat(20), '🅱'],
    ['a row of exclamation marks after a Chinese word', `太好了${'！'.repeat(14)}`, '！'],
    ['keycaps', '1️⃣2️⃣3️⃣'.repeat(6), '⃣'],
  ])('%s with no spaces stays inside its column, and the columns after it stay on the sheet', async (_label, purpose, counted) => {
    // pdfmake never breaks a line between two symbols, so a run of them was one unbreakable word:
    // wide enough, in these fonts, to push a mileage report's odometer readings off the sheet.
    const { mileagePdfBytes } = await import('./generate');
    const mileage: MileageSnapshot = {
      reportNumber: '3-2026', seq: 3, year: 2026, reportDate: '2026-07-31',
      periodStart: '2026-07-01', periodEnd: '2026-07-31', vehicle: 'Ford F-150 · ABC 123',
      inspectorName: 'Jane Tester', inspectorAddress: '123 Test Street', inspectorNumber: '00000', logoDataUrl: '',
      trips: [{ position: 0, date: '2026-07-02', from: purpose, to: purpose, purpose, startOdometerKm: 100111, endOdometerKm: 100153, distanceKm: 42 }],
      totalKm: 42,
    };
    const bytes = await mileagePdfBytes(mileage);
    expect(rightmostInk(bytes)).toBeLessThanOrEqual(572.5);
    const text = pdfText(bytes);
    expect(text).toMatch(/100,?111/);
    expect(text).toMatch(/100,?153/);
    // Every character is there, three times over (from, to, purpose).
    expect(text.split(counted).length - 1).toBe(3 * (purpose.split(counted).length - 1));
  });

  test.each([
    ['in Chinese', '这是一个很长的中文描述用来测试自动换行。'.repeat(110), '很', 110],
    ['in English', 'Brake work on the front axle, with new pads and rotors. '.repeat(120), 'pads', 120],
    ['in emoji', '👍'.repeat(2500), '👍', 2500],
  ])('an expense report whose first expense has pages of description %s still prints that expense', async (_label, description, counted, times) => {
    // Kept on one page with its section's headings, a row taller than a page was left out of the
    // PDF, table and all, while its amount stayed in the totals.
    const { expensePdfBytes } = await import('./generate');
    const snapshot = buildExpenseSnapshot({
      seq: 7, year: 2026, reportDate: '2026-07-15', periodStart: '2026-07-01', periodEnd: '2026-07-15',
      items: [
        { position: 0, category: 'vehicle', date: '2026-07-02', description: `STARTMARK ${description} ENDMARK`, amountCents: 26_271 },
        { position: 1, category: 'vehicle', date: '2026-07-03', description: 'Parking', amountCents: 800 },
        { position: 2, category: 'general', date: '2026-07-04', description: 'Postage', amountCents: 300 },
      ],
    }, settings, 7);
    const text = pdfText(await expensePdfBytes(snapshot));
    expect(text).toContain('STARTMARK');
    expect(text).toContain('ENDMARK');
    expect(text.split(counted).length - 1).toBe(times);
    expect(text).toContain('2026-07-02');
    // Its own amount on its row, as well as in the subtotal.
    expect(text.split('$262.71').length - 1).toBe(1);
    expect(text).toContain('Parking');
    expect(text).toMatch(/Vehicle expenses subtotal\s+\$270\.71/);
  });

  test.each([
    ['a long description in Chinese', '这是一个很长的中文描述用来测试自动换行。'.repeat(120), '很', 120],
    ['a long run of emoji', '👍'.repeat(700), '👍', 700],
    ['long text in a mix of scripts', 'Brake work 刹车维修 ブレーキ 브레이크 🚗 '.repeat(90), '🚗', 90],
  ])('%s is all there, with its amount beside it', async (_label, body, character, times) => {
    const { reportPdfBytes } = await import('./generate');
    const text = pdfText(await reportPdfBytes(report(`STARTMARK ${body} ENDMARK`)));
    expect(text).toContain('STARTMARK');
    expect(text).toContain('ENDMARK');
    expect(text, 'its amount beside it, not only in the totals').toMatch(/7-2026\s+\$371\.23/);
    expect(text.split(character).length - 1, `every ${character}`).toBe(times);
  });
});
