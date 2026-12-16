import { describe, expect, test, vi } from 'vitest';
import { printable, provideFonts, type FontRegistry } from './fallbackFonts';

function registry(): FontRegistry & { files: Map<string, Uint8Array>; fonts: Record<string, unknown> } {
  const files = new Map<string, Uint8Array>();
  const fonts: Record<string, unknown> = {};
  return {
    files,
    fonts,
    virtualfs: {
      existsSync: (name) => files.has(name),
      writeFileSync: (name, content) => { files.set(name, content); },
    },
    addFonts: (added) => { Object.assign(fonts, added); },
  };
}

describe('a document made ready for the PDF', () => {
  test('one with ordinary text names no extra font and keeps its text as it was', () => {
    const original = { content: [{ text: 'Year-End Report 2026' }, { table: { body: [['Fuel', { text: '$45.00', alignment: 'right' }]] } }] };
    const ready = printable(original);
    expect(ready.fonts).toEqual([]);
    expect(ready.doc).toEqual(original);
  });

  test('Chinese and emoji are set in their fonts, wherever text is printed', () => {
    const ready = printable({
      content: [
        { text: '北京汽车 Ltd', bold: true },
        { table: { body: [['Paid 👍', { text: 'Fuel', noWrap: true }]] } },
      ],
      styles: { th: { font: 'kept' } },
      info: { title: '北京' },
    });
    expect(ready.fonts.sort()).toEqual(['PdfCjk', 'PdfEmoji']);
    expect(ready.doc).toEqual({
      content: [
        { text: [{ text: '北京汽车', font: 'PdfCjk' }, ' Ltd'], bold: true },
        { table: { body: [[{ text: ['Paid ', { text: '👍', font: 'PdfEmoji' }] }, { text: 'Fuel', noWrap: true }]] } },
      ],
      // Not printed text: left alone.
      styles: { th: { font: 'kept' } },
      info: { title: '北京' },
    });
  });

  test('a long run with no spaces can still wrap, each piece in its font', () => {
    const run = `REF${'加'.repeat(30)}`;
    const ready = printable({ content: [{ text: run }] }) as unknown as { doc: { content: Array<{ text: Array<string | { text: string }> }> } };
    const pieces = ready.doc.content[0].text;
    expect(pieces.length).toBeGreaterThan(2);
    expect(pieces.map((piece) => (typeof piece === 'string' ? piece : piece.text)).join('')).toBe(run);
    expect(pieces[0]).toBe('REF');
  });

  test('a footer made page by page gets the same treatment, and its fonts are known beforehand', () => {
    const ready = printable({
      content: [{ text: 'Trips' }],
      footer: (page: number, pages: number) => ({ columns: [{ text: `トヨタ · ABC 123` }, { text: `Page ${page} of ${pages}` }] }),
    }) as unknown as { doc: { footer(page: number, pages: number): unknown }; fonts: string[] };
    expect(ready.fonts).toEqual(['PdfCjk']);
    expect(ready.doc.footer(2, 5)).toEqual({
      columns: [{ text: [{ text: 'トヨタ', font: 'PdfCjk' }, ' · ABC 123'] }, { text: 'Page 2 of 5' }],
    });
  });

  test('a long stretch with symbols in it gets a place to break on each side of every symbol', () => {
    const pieces = (text: string) => (printable({ content: [{ text }] }).doc as unknown as { content: Array<{ text: unknown }> }).content[0].text;
    const tick = { text: '☑', font: 'PdfEmoji' };
    const star = { text: '★', font: 'PdfCjk' };
    const gap = '\u200b';
    expect(pieces('☑☑☑☑☑☑☑')).toEqual([tick, gap, tick, gap, tick, gap, tick, gap, tick, gap, tick, gap, tick]);
    expect(pieces('ab☑cd★★ef')).toEqual(['ab', gap, tick, gap, 'cd', gap, star, gap, star, gap, 'ef']);
    // Only that stretch: the words around it are as they were.
    expect(pieces('Paid ☑☑☑☑☑☑☑ in full')).toEqual(['Paid ', tick, gap, tick, gap, tick, gap, tick, gap, tick, gap, tick, gap, tick, ' in full']);
    // With Chinese in it, which needs no help: that part stays whole.
    expect(pieces('✓✓✓北京汽车✓✓')).toEqual([
      { text: '✓', font: 'PdfCjk' }, gap, { text: '✓', font: 'PdfCjk' }, gap, { text: '✓', font: 'PdfCjk' }, gap,
      { text: '北京汽车', font: 'PdfCjk' }, gap, { text: '✓', font: 'PdfCjk' }, gap, { text: '✓', font: 'PdfCjk' },
    ]);
  });

  test('a short stretch, or one with no such symbol, has nothing added to it', () => {
    const pieces = (text: string) => (printable({ content: [{ text }] }).doc as unknown as { content: Array<{ text: unknown }> }).content[0].text;
    expect(pieces('Tyres✓')).toEqual(['Tyres', { text: '✓', font: 'PdfCjk' }]);
    expect(pieces('東京→大阪')).toEqual([{ text: '東京→大阪', font: 'PdfCjk' }]);
    expect(pieces('北京汽车检测有限公司')).toEqual([{ text: '北京汽车检测有限公司', font: 'PdfCjk' }]);
    expect(pieces('👍👍👍👍👍👍👍👍')).toEqual([{ text: '👍👍👍👍👍👍👍👍', font: 'PdfEmoji' }]);
    expect(JSON.stringify(printable({ content: [{ text: `REF${'A1B2'.repeat(20)}` }] }).doc)).not.toContain('\u200b');
  });

  test('in the main font only, nothing names another font', () => {
    const ready = printable({ content: [{ text: '北京 👍' }] }, true);
    expect(ready).toEqual({ doc: { content: [{ text: '北京 👍' }] }, fonts: [] });
  });
});

describe('the extra fonts', () => {
  test('are read once, when first needed, and made known under their names', async () => {
    const pdfMake = registry();
    const read = vi.fn(async (file: string) => new TextEncoder().encode(file));
    expect(await provideFonts(pdfMake, [], read)).toBe(true);
    expect(read).not.toHaveBeenCalled();

    expect(await provideFonts(pdfMake, ['PdfCjk'], read)).toBe(true);
    expect(await provideFonts(pdfMake, ['PdfCjk', 'PdfEmoji'], read)).toBe(true);
    expect(read.mock.calls.map(([file]) => file)).toEqual(['NotoSansCJKsc-Regular.otf', 'NotoEmoji-Regular.ttf']);
    expect([...pdfMake.files.keys()]).toEqual(['NotoSansCJKsc-Regular.otf', 'NotoEmoji-Regular.ttf']);
    const one = (file: string) => ({ normal: file, bold: file, italics: file, bolditalics: file });
    expect(pdfMake.fonts).toEqual({ PdfCjk: one('NotoSansCJKsc-Regular.otf'), PdfEmoji: one('NotoEmoji-Regular.ttf') });
  });

  test('two PDFs asking at once read the file once', async () => {
    const pdfMake = registry();
    const read = vi.fn(async () => new Uint8Array([1]));
    expect(await Promise.all([provideFonts(pdfMake, ['PdfCjk'], read), provideFonts(pdfMake, ['PdfCjk'], read)])).toEqual([true, true]);
    expect(read).toHaveBeenCalledTimes(1);
  });

  test('a font that cannot be read is reported, not thrown, and tried again next time', async () => {
    const pdfMake = registry();
    const read = vi.fn<(file: string) => Promise<Uint8Array>>().mockRejectedValueOnce(new Error('not found'));
    expect(await provideFonts(pdfMake, ['PdfEmoji'], read)).toBe(false);
    expect(pdfMake.fonts).toEqual({});

    read.mockResolvedValue(new Uint8Array([1]));
    expect(await provideFonts(pdfMake, ['PdfEmoji'], read)).toBe(true);
    expect(read).toHaveBeenCalledTimes(2);
  });
});
