import { describe, expect, test } from 'vitest';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildExpenseSnapshot } from '../expense/snapshot';
import type { Settings } from '../types';
import { expensePdfBytes, expenseSummaryPdfBytes, reportPdfBytes } from './generate';

/**
 * What a reader of the finished PDF sees, by way of poppler's `pdftotext`.
 * These run wherever that tool is installed (not on the Windows release
 * runner): the failures they guard against are in pdfmake's layout, which only
 * shows in the rendered file.
 */
function pdftotextAvailable(): boolean {
  try {
    execFileSync('pdftotext', ['-v'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}

function pdfText(bytes: Uint8Array, mode: '-layout' | '-raw'): string {
  const dir = mkdtempSync(join(tmpdir(), 'invoice-report-pdf-'));
  try {
    const file = join(dir, 'report.pdf');
    writeFileSync(file, bytes);
    return execFileSync('pdftotext', [mode, file, '-'], { encoding: 'utf8' });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const settings: Settings = {
  inspectorName: 'Jane Tester', inspectorAddress: '123 Test Street', inspectorNumber: 'ON-42',
  gstHstRegistrationNumber: '', billToName: '', billToAddress: '', registered: false,
  taxRateBp: 0, defaultCompletedFeeCents: 0, defaultNoshowFeeCents: 0,
  paymentEmail: '', footerNotes: '', logoDataUrl: '',
};

async function renderedExpenseSummary(description: string, mode: '-layout' | '-raw' = '-layout'): Promise<string> {
  const bytes = await expenseSummaryPdfBytes({
    rangeLabel: 'All time',
    preparedOn: '2026-12-01',
    businessName: 'Review fixture',
    level: 'items',
    reports: [{ id: 1, reportNumber: '7-2026', reportDate: '2026-06-01', totalCents: 37123, status: 'finalized' }],
    items: [{
      reportId: 1, reportNumber: '7-2026', reportDate: '2026-06-01', itemId: 1, itemDate: '2026-06-01', position: 0,
      category: 'vehicle', section: 'vehicle', sectionLocked: true, typeId: 1, typeName: 'Fuel',
      description, amountCents: 37123,
    }],
  } as never);
  return pdfText(bytes, mode);
}

/** The line of the detail table that carries the expense's own amount and report number. */
function detailLine(text: string): string | undefined {
  return text.split('\n').find((line) => line.includes('7-2026') && line.includes('$371.23'));
}

describe.skipIf(!pdftotextAvailable())('an expense in the finished PDF', () => {
  test('an ordinary one shows its description, report number and amount', async () => {
    const text = await renderedExpenseSummary('Four winter tires');
    expect(detailLine(text)).toContain('Four winter tires');
  });

  test('a long reference with no spaces does not push the report number and amount off the page', async () => {
    const reference = `REF${'A1B2C3D4E5'.repeat(8)}`;
    expect(detailLine(await renderedExpenseSummary(reference))).toBeDefined();
    // All of it is there, wrapped inside its own column (read cell by cell).
    expect((await renderedExpenseSummary(reference, '-raw')).replace(/\s+/g, '')).toContain(reference);
  });

  test.each([
    ['NEXT LINE characters', 'Line\u0085'.repeat(72)],
    ['line separators', 'Inspection note\u2028'.repeat(60)],
    // Short enough to be kept whole on a page, so only joining the lines saves it.
    ['many short NEXT LINE lines', 'A\u0085'.repeat(140)],
    ['many short separated lines', 'A\u2028'.repeat(140)],
    ['ordinary new lines', 'Shop supplies and fees\n'.repeat(42)],
    ['a very long description', 'Brake work on the front axle. '.repeat(200)],
    ['a very long run with no spaces', 'X'.repeat(3000)],
    // The longest descriptions that are still kept whole on a page, in the widest letters there are.
    ['450 characters of the widest letters', 'WWWWWWWWWW '.repeat(39)],
    ['450 characters of wide letters with no spaces', 'M'.repeat(430)],
    ['just over the limit for a whole row', 'WWWWWWWWWW '.repeat(42)],
  ])('one with %s is still in the PDF, start to end', async (_label, body) => {
    const text = await renderedExpenseSummary(`STARTMARK ${body} ENDMARK`);
    expect(text).toContain('STARTMARK');
    expect(text).toContain('ENDMARK');
    expect(text, 'its amount beside it, not only in the totals').toMatch(/7-2026\s+\$371\.23/);
  });
});

describe.skipIf(!pdftotextAvailable())('the date beside a long description', () => {
  test('stays on one line, on the line where the description starts', async () => {
    // pdfmake narrowed the date column to its longest word once another column held a lot of
    // text: "Jun 1, 2026" was printed as three lines, and could be split between two pages.
    const description = `STARTMARK ${'Front brake pads and rotors replaced after the autumn inspection run. '.repeat(6)}ENDMARK`;
    const text = await renderedExpenseSummary(description);
    const line = text.split('\n').find((entry) => entry.includes('STARTMARK'));
    expect(line).toMatch(/Jun 1, 2026\s+STARTMARK/);
    expect(line).toMatch(/7-2026\s+\$371\.23/);
    expect(text).toContain('ENDMARK');
  });
});

describe.skipIf(!pdftotextAvailable())('a section at the foot of a page', () => {
  function pagesOf(bytes: Uint8Array): string[][] {
    return pdfText(bytes, '-layout').split('\f').map((page) => (
      page.split('\n').map((line) => line.trim()).filter((line) => line !== '' && !/^Page \d+ of \d+$/.test(line))
    )).filter((lines) => lines.length > 0);
  }

  test('never leaves its heading, or its column headings, there with no row under them', async () => {
    const stranded: string[] = [];
    let sawTheSectionStartAPage = false;
    // Enough different lengths of the first section for the second to fall everywhere around a page turn.
    for (let filler = 26; filler <= 44; filler += 1) {
      const table = (label: string, count: number) => ({
        type: 'table' as const,
        showHeader: true,
        columns: [{ header: `${label} item`, width: 'fill' as const }, { header: 'Cost', width: 'fit' as const, align: 'right' as const }],
        rows: Array.from({ length: count }, (_, index) => ({
          kind: 'normal' as const, cells: [{ text: `${label} ${index + 1}` }, { text: '$1.00', align: 'right' as const }],
        })),
      });
      const bytes = await reportPdfBytes({
        byline: 'Review fixture', rangeLabel: 'All time',
        pages: [{ title: 'Detail', blocks: [table('First', filler), { type: 'heading', text: 'Second section' }, table('Second', 3)] }],
      });
      for (const lines of pagesOf(bytes)) {
        const last = lines[lines.length - 1];
        if (last === 'Second section' || /^Second item\s+Cost$/.test(last)) stranded.push(`${filler} rows: page ends with "${last}"`);
        if (lines[0] === 'Second section') sawTheSectionStartAPage = true;
      }
    }
    expect(stranded).toEqual([]);
    expect(sawTheSectionStartAPage, 'the fixture does put the section at a page turn').toBe(true);
  });
});

describe.skipIf(!pdftotextAvailable())('a group heading at the foot of a page', () => {
  test('starts the next page instead, whole, and leaves nothing behind', async () => {
    const stranded: string[] = [];
    let sawAGroupStartAPage = false;
    for (let first = 28; first <= 40; first += 1) {
      const group = (label: string, total: string) => ({ kind: 'group' as const, cells: [{ text: label, colSpan: 2 }, { text: total, align: 'right' as const }] });
      const items = (label: string, count: number) => Array.from({ length: count }, (_, index) => ({
        kind: 'normal' as const, cells: [{ text: 'Jun 1, 2026' }, { text: `${label} ${index + 1}` }, { text: '$1.00', align: 'right' as const }],
      }));
      const bytes = await reportPdfBytes({
        byline: 'Review fixture', rangeLabel: 'All time',
        pages: [{ title: 'Detail', blocks: [{
          type: 'table', showHeader: true,
          columns: [{ header: 'Date', width: 'fit' }, { header: 'Description', width: 'fill' }, { header: 'Amount', width: 'fit', align: 'right' }],
          rows: [group('Fuel', '$900.00'), ...items('Fill-up', first), group('Tires', '$800.00'), ...items('Tire', 20), group('Parking', '$700.00'), ...items('Stall', 30)],
        }] }],
      });
      const pages = pdfText(bytes, '-layout').split('\f').map((page) => (
        page.split('\n').map((line) => line.trim()).filter((line) => line !== '' && !/^Page \d+ of \d+$/.test(line))
      )).filter((lines) => lines.length > 0);
      pages.forEach((lines, pageIndex) => {
        const last = lines[lines.length - 1];
        if (pageIndex < pages.length - 1 && /^(Fuel|Tires|Parking)\b/.test(last)) stranded.push(`${first} rows: page ends with "${last}"`);
        // After the repeated column headings.
        if (pageIndex > 0 && /^(Tires|Parking)\b/.test(lines[1] ?? '')) sawAGroupStartAPage = true;
        for (const line of lines) {
          // A heading and its total are one row: never one without the other, as when only part of a row is moved.
          if (/^(Fuel|Tires|Parking)$/.test(line) || /^\$[789]00\.00$/.test(line)) stranded.push(`${first} rows: "${line}" on its own`);
        }
      });
    }
    expect(stranded).toEqual([]);
    expect(sawAGroupStartAPage, 'the fixture does put a group heading at a page turn').toBe(true);
  });
});

describe.skipIf(!pdftotextAvailable())('a table that opens with a very long group heading', () => {
  test('still prints every row under it', async () => {
    // The amounts stayed in the total while one expense was missing from the list.
    const name = `TYPESTART ${'Fuel and everything to do with running the car. '.repeat(64)}TYPEEND`;
    const bytes = await reportPdfBytes({
      byline: 'Review fixture', rangeLabel: 'All time',
      pages: [{ title: 'Detail', blocks: [{
        type: 'table', showHeader: true,
        columns: [{ header: 'Date', width: 'fit' }, { header: 'Description', width: 'fill' }, { header: 'Amount', width: 'fit', align: 'right' }],
        rows: [
          { kind: 'group', cells: [{ text: name, colSpan: 2 }, { text: '$6.06', align: 'right' }] },
          ...Array.from({ length: 6 }, (_, index) => ({
            kind: 'normal' as const, cells: [{ text: 'Jun 1, 2026' }, { text: `EXPENSE-${index + 1}` }, { text: `$1.0${index + 1}`, align: 'right' as const }],
          })),
        ],
      }] }],
    });
    const text = pdfText(bytes, '-layout');
    expect(text).toContain('TYPESTART');
    expect(text).toContain('TYPEEND');
    for (let index = 1; index <= 6; index += 1) expect(text).toMatch(new RegExp(`EXPENSE-${index}\\s+\\$1\\.0${index}`));
  });
});

describe.skipIf(!pdftotextAvailable())('a group heading carried to the next page', () => {
  test('is carried only when the row under it really did not fit, however long that row is', async () => {
    const wasted: string[] = [];
    let carried = 0;
    for (let first = 20; first <= 44; first += 1) {
      const item = (text: string) => ({ kind: 'normal' as const, cells: [{ text: 'Jun 1, 2026' }, { text }, { text: '$1.00', align: 'right' as const }] });
      const group = (label: string) => ({ kind: 'group' as const, cells: [{ text: label, colSpan: 2 }, { text: '$800.00', align: 'right' as const }] });
      const bytes = await reportPdfBytes({
        byline: 'Review fixture', rangeLabel: 'All time',
        pages: [{ title: 'Detail', blocks: [{
          type: 'table', showHeader: true,
          columns: [{ header: 'Date', width: 'fit' }, { header: 'Description', width: 'fill' }, { header: 'Amount', width: 'fit', align: 'right' }],
          rows: [
            group('Fuel'), ...Array.from({ length: first }, (_, index) => item(`Fill-up ${index + 1}`)),
            // About seven lines of text: an estimate of its height in the widest letters is three times that.
            group('Tires'), item(`LONGROW ${'Front brake pads and rotors replaced after the autumn run. '.repeat(7)}`), item('Tire 2'), item('Tire 3'),
          ],
        }] }],
      });
      const pages = pdfText(bytes, '-layout').split('\f').map((page) => (
        page.split('\n').map((line) => line.trim()).filter((line) => line !== '' && !/^Page \d+ of \d+$/.test(line))
      )).filter((lines) => lines.length > 0);
      if (pages.length < 2 || !/^Tires\b/.test(pages[1][1] ?? '')) continue;
      carried += 1;
      // On the second page: the heading, then the long row up to the next row. That many lines were needed.
      const needed = pages[1].findIndex((line) => /^Jun 1, 2026\s+Tire 2/.test(line)) - 1;
      // A page of one-line rows holds 38 to 40 lines here; the first page had this many.
      const spare = 39 - pages[0].length;
      if (spare > needed + 1) wasted.push(`${first} fill-ups: ${spare} lines left on page 1, ${needed} needed`);
    }
    expect(carried, 'the fixture does carry the heading at some lengths').toBeGreaterThan(0);
    expect(wasted).toEqual([]);
  });
});

describe.skipIf(!pdftotextAvailable())('two group headings near the foot of a page', () => {
  test('moving the second to the next page does not drag the first after it', async () => {
    // "Tires" has one expense; "Other" opens with a long one. Where Other is left at the foot of a
    // page it is given a page break. Laid out again, the row after Tires's expense (Other) is
    // reported on the next page, which is also how a stranded Tires would look: Tires was then
    // moved as well, and Other again, leaving a page with one heading and one row on it.
    const wasted: string[] = [];
    let otherCarried = 0;
    for (let first = 22; first <= 40; first += 1) {
      const item = (text: string) => ({ kind: 'normal' as const, cells: [{ text: 'Jun 1, 2026' }, { text }, { text: '$1.00', align: 'right' as const }] });
      const group = (label: string) => ({ kind: 'group' as const, cells: [{ text: label, colSpan: 2 }, { text: '$800.00', align: 'right' as const }] });
      const bytes = await reportPdfBytes({
        byline: 'Review fixture', rangeLabel: 'All time',
        pages: [{ title: 'Detail', blocks: [{
          type: 'table', showHeader: true,
          columns: [{ header: 'Date', width: 'fit' }, { header: 'Description', width: 'fill' }, { header: 'Amount', width: 'fit', align: 'right' }],
          rows: [
            group('Fuel'), ...Array.from({ length: first }, (_, index) => item(`Fill-up ${index + 1}`)),
            group('Tires'), item('One tire'),
            group('Other'), item(`LONGROW ${'Front brake pads and rotors replaced after the autumn run. '.repeat(7)}`), item('Sundry 2'), item('Sundry 3'),
          ],
        }] }],
      });
      const pages = pdfText(bytes, '-layout').split('\f').map((page) => (
        page.split('\n').map((line) => line.trim()).filter((line) => line !== '' && !/^Page \d+ of \d+$/.test(line))
      )).filter((lines) => lines.length > 0);
      if (pages.length > 2) wasted.push(`${first} fill-ups: ${pages.length} pages`);
      if (pages.length < 2) continue;
      const top = pages[1][1] ?? '';
      if (/^Other\b/.test(top)) otherCarried += 1;
      // Tires and its one expense take two lines: carried, they must not have had room for both.
      if (/^Tires\b/.test(top) && 39 - pages[0].length > 3) wasted.push(`${first} fill-ups: Tires carried with ${39 - pages[0].length} lines left on page 1`);
    }
    expect(otherCarried, 'the fixture does carry Other at some lengths').toBeGreaterThan(0);
    expect(wasted).toEqual([]);
  });
});

describe.skipIf(!pdftotextAvailable())('a section whose first expense is a long one', () => {
  test('keeps its headings with the start of that expense, at every place a page can turn', async () => {
    // The first expense under "Computer & equipment" was a receipt with a 600-character web address.
    // Counted whole, it made the opening of the table look too long to keep together, and the
    // section heading, column headings and type heading were left at the foot of a page.
    const stranded: string[] = [];
    let turned = 0;
    const receipt = `Receipt: https://receipts.example.com/${'a1b2c3d4e5'.repeat(58)} URLEND`;
    for (let filler = 24; filler <= 42; filler += 1) {
      const columns = [{ header: 'Date', width: 'fit' as const }, { header: 'Description', width: 'fill' as const }, { header: 'Amount', width: 'fit' as const, align: 'right' as const }];
      const item = (text: string) => ({ kind: 'normal' as const, cells: [{ text: 'Jun 1, 2026' }, { text }, { text: '$1.00', align: 'right' as const }] });
      const bytes = await reportPdfBytes({
        byline: 'Review fixture', rangeLabel: 'All time',
        pages: [{ title: 'Detail', blocks: [
          { type: 'heading', text: 'Vehicle expenses' },
          { type: 'table', showHeader: true, columns, rows: Array.from({ length: filler }, (_, index) => item(`Fill-up ${index + 1}`)) },
          { type: 'heading', text: 'General/Admin expenses' },
          { type: 'table', showHeader: true, columns, rows: [
            { kind: 'group', cells: [{ text: 'Computer & equipment', colSpan: 2 }, { text: '$3.00', align: 'right' }] },
            item(receipt), item('Cable'), item('Mouse'),
          ] },
        ] }],
      });
      const text = pdfText(bytes, '-layout');
      expect(text).toContain('URLEND');
      const pages = text.split('\f').map((page) => (
        page.split('\n').map((line) => line.trim()).filter((line) => line !== '' && !/^Page \d+ of \d+$/.test(line))
      )).filter((lines) => lines.length > 0);
      if (pages.length > 1) turned += 1;
      pages.slice(0, -1).forEach((lines, index) => {
        const last = lines[lines.length - 1];
        if (/^(General\/Admin expenses|Computer & equipment\b.*|Date\s+Description\s+Amount)$/.test(last)) stranded.push(`${filler} fill-ups: page ${index + 1} ends with "${last}"`);
      });
    }
    expect(turned, 'the fixture does turn a page at some lengths').toBeGreaterThan(5);
    expect(stranded).toEqual([]);
  });
});

describe.skipIf(!pdftotextAvailable())('a heading over a table whose first row wraps', () => {
  test('is not left at the foot of a page when that row is carried overleaf', async () => {
    // pdfmake lists a carried row of several lines on both pages: only its first line's page is
    // corrected. Found on either, the row looked as if it were still under its heading.
    const stranded: string[] = [];
    let turned = 0;
    const client = `${'Northside Auto Auction and Remarketing Centre '.repeat(5)}of Greater Toronto`;
    for (let filler = 24; filler <= 44; filler += 1) {
      const invoices = Array.from({ length: filler }, (_, index) => ({ kind: 'normal' as const, cells: [{ text: `${index + 1}-2026` }, { text: 'Jun 1, 2026' }, { text: '$38.00', align: 'right' as const }] }));
      const bytes = await reportPdfBytes({
        byline: 'Review fixture', rangeLabel: '2026',
        pages: [{ title: 'Year-End Report', blocks: [
          { type: 'heading', text: 'Invoices' },
          { type: 'table', showHeader: true, columns: [{ header: 'Invoice #', width: 'fit' }, { header: 'Date', width: 'fill' }, { header: 'Total', width: 'fit', align: 'right' }], rows: invoices },
          { type: 'heading', text: 'Income by client' },
          { type: 'table', showHeader: true, columns: [{ header: 'Client', width: 'fill' }, { header: 'Inspections', width: 'fit', align: 'right' }, { header: 'Amount (before tax)', width: 'fit', align: 'right' }], rows: [
            { kind: 'normal', cells: [{ text: client }, { text: '12', align: 'right' }, { text: '$456.00', align: 'right' }] },
            { kind: 'normal', cells: [{ text: 'Lakeview Motors' }, { text: '3', align: 'right' }, { text: '$114.00', align: 'right' }] },
          ] },
        ] }],
      });
      const pages = pdfText(bytes, '-layout').split('\f').map((page) => (
        page.split('\n').map((line) => line.trim()).filter((line) => line !== '' && !/^Page \d+ of \d+$/.test(line))
      )).filter((lines) => lines.length > 0);
      if (pages.length > 1) turned += 1;
      pages.slice(0, -1).forEach((lines, index) => {
        const last = lines[lines.length - 1];
        if (/^(Income by client|Client\s+Inspections\s+Amount.*)$/.test(last)) stranded.push(`${filler} invoices: page ${index + 1} ends with "${last}"`);
      });
    }
    expect(turned, 'the fixture does turn a page at some lengths').toBeGreaterThan(5);
    expect(stranded).toEqual([]);
  });
});

describe.skipIf(!pdftotextAvailable())('a section with no expenses, shown as a line with its total', () => {
  test('is a line like any other: it is not kept with the line after it', async () => {
    // "General/Admin expenses $0.00" was taken for a heading over the lines that follow it.
    // Carried to the next page with them, and then again, it ended on a page of its own.
    const type = (index: number) => ({
      reportId: 1, reportNumber: '7-2026', reportDate: '2026-06-01', itemId: index + 1, itemDate: '2026-06-01', position: index,
      category: 'vehicle', section: 'vehicle', sectionLocked: true, typeId: index + 1, typeName: `Vehicle type ${String(index + 1).padStart(2, '0')}`,
      description: `Expense ${index + 1}`, amountCents: 199,
    });
    for (const [types, withUnsorted] of Array.from({ length: 24 }, (_, index) => [22 + (index >> 1), index % 2 === 0] as const)) {
      const bytes = await expenseSummaryPdfBytes({
        rangeLabel: 'All time', preparedOn: '2026-12-01', businessName: 'Review fixture', level: 'types',
        reports: [{ id: 1, reportNumber: '7-2026', reportDate: '2026-06-01', totalCents: 199 * (types + 1), status: 'finalized' }],
        items: [
          ...Array.from({ length: types }, (_, index) => type(index)),
          ...(withUnsorted ? [{ ...type(types), category: 'general', section: null, sectionLocked: false, typeId: null, typeName: null, description: 'Not sorted' }] : []),
        ],
      } as never);
      const pages = pdfText(bytes, '-layout').split('\f').map((page) => (
        page.split('\n').map((line) => line.trim()).filter((line) => line !== '' && !/^Page \d+ of \d+$/.test(line))
      )).filter((lines) => lines.length > 0);
      expect(pages.length, `${types} types`).toBeLessThanOrEqual(2);
      // No page of a single line between two others.
      for (const lines of pages.slice(0, -1)) expect(lines.length, `${types} types`).toBeGreaterThan(3);
      expect(pages.flat().some((line) => /^Total expenses\s+\$/.test(line))).toBe(true);
      // The total is never the only line on the last page: the line before it comes with it.
      const lastPage = pages[pages.length - 1];
      const totalAt = lastPage.findIndex((line) => /^Total expenses\s+\$/.test(line));
      if (pages.length > 1 && totalAt !== -1) expect(totalAt, `${types} types${withUnsorted ? ' and an unsorted expense' : ''}`).toBeGreaterThan(0);
    }
  });
});

describe.skipIf(!pdftotextAvailable())('three types of 19, 1 and 3 expenses', () => {
  test('never take a third page, however the first page fills', async () => {
    // Repairing the third heading once made the second look stranded, and gave it a page of its own.
    const sparse: string[] = [];
    for (let extra = 0; extra <= 22; extra += 1) {
      const item = (text: string) => ({ kind: 'normal' as const, cells: [{ text: 'Jun 1, 2026' }, { text }, { text: '$1.19', align: 'right' as const }] });
      const group = (label: string) => ({ kind: 'group' as const, cells: [{ text: label, colSpan: 2 }, { text: '$9.99', align: 'right' as const }] });
      const bytes = await reportPdfBytes({
        byline: 'Review fixture', rangeLabel: 'All time',
        pages: [{ title: 'Detail', blocks: [{
          type: 'table', showHeader: true,
          columns: [{ header: 'Date', width: 'fit' }, { header: 'Description', width: 'fill' }, { header: 'Amount', width: 'fit', align: 'right' }],
          rows: [
            group('Fuel'), ...Array.from({ length: 19 + extra }, (_, index) => item(`Fill-up ${index + 1}`)),
            group('Tires'), item('One tire'),
            group('Other'), item('Sundry 1'), item('Sundry 2'), item('Sundry 3'),
          ],
        }] }],
      });
      const text = pdfText(bytes, '-layout');
      const pages = text.split('\f').map((page) => (
        page.split('\n').map((line) => line.trim()).filter((line) => line !== '' && !/^Page \d+ of \d+$/.test(line))
      )).filter((lines) => lines.length > 0);
      if (pages.length > 2) sparse.push(`${19 + extra} fill-ups: ${pages.length} pages`);
      if ((text.match(/\$1\.19/g) ?? []).length !== 19 + extra + 4) sparse.push(`${19 + extra} fill-ups: an expense is missing or doubled`);
      for (const [index, lines] of pages.entries()) {
        if (index < pages.length - 1 && /^(Fuel|Tires|Other)\b/.test(lines[lines.length - 1])) sparse.push(`${19 + extra} fill-ups: page ${index + 1} ends with a heading`);
      }
    }
    expect(sparse).toEqual([]);
  });
});

describe.skipIf(!pdftotextAvailable())('an expense report\'s own PDF', () => {
  test('a long reference with no spaces does not push the amount off the page', async () => {
    const reference = `REF${'A1B2C3D4E5'.repeat(12)}`;
    const snapshot = buildExpenseSnapshot({
      seq: 7, year: 2026, reportDate: '2026-07-31', periodStart: '2026-07-01', periodEnd: '2026-07-31',
      items: [{ position: 0, category: 'vehicle', date: '2026-07-02', description: reference, amountCents: 37123 }],
    }, settings, 7);
    const bytes = await expensePdfBytes(snapshot);
    // Its own row carries the amount at the right edge, beside the first line of the reference.
    expect(pdfText(bytes, '-layout')).toMatch(/2026-07-02\s+REFA1B2\S*\s+\$371\.23/);
    expect(pdfText(bytes, '-raw').replace(/\s+/g, '')).toContain(reference);
  });
});
