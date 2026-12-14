import { describe, expect, test } from 'vitest';
import * as vfsModule from 'pdfmake/build/vfs_fonts';
import { PDF_FONT_RANGES, pdfFontCovers } from './fontCoverage';

describe('which text a PDF can show', () => {
  test('English, French and the punctuation the reports use', () => {
    expect(pdfFontCovers('Year-End Report 2026 — Général/Admin: 1 234,56 $ “café” Noël façade')).toBe(true);
    expect(pdfFontCovers('Income before tax\n\tHST collected · 13% • € £ ™ №')).toBe(true);
    expect(pdfFontCovers('')).toBe(true);
  });

  test('not Chinese, Japanese, Korean, Arabic or Hebrew names, nor emoji', () => {
    for (const text of ['李四 Auto', 'トヨタ', '현대', 'شركة', 'מוסך', 'Paid 👍', 'Tyres ✓']) {
      expect(pdfFontCovers(text), text).toBe(false);
    }
  });

  test('the table matches the font the PDFs are made with', async () => {
    // @ts-expect-error pdfmake's own font library, which ships no type declarations
    const fontkit = await import('fontkit').catch(() => null);
    if (!fontkit) return; // the font library is pdfmake's own; skip if it is not laid out where we can load it
    const files = ((vfsModule as unknown as { default?: Record<string, string> }).default ?? vfsModule) as Record<string, string>;
    const fonts = Object.keys(files)
      .filter((name) => name.endsWith('.ttf'))
      .map((name) => fontkit.create(Buffer.from(files[name], 'base64')) as unknown as {
        hasGlyphForCodePoint(codePoint: number): boolean;
      });
    expect(fonts.length).toBeGreaterThan(0);
    const inFont = (codePoint: number) => fonts.every((font) => font.hasGlyphForCodePoint(codePoint));
    const inTable = (codePoint: number) => PDF_FONT_RANGES.some(([first, last]) => codePoint >= first && codePoint <= last);
    const wronglyListed: string[] = [];
    for (let codePoint = 0x20; codePoint <= 0xffff; codePoint += 1) {
      // Listing a character the font lacks would print a box; leaving one out only costs the PDF route.
      if (inTable(codePoint) && !inFont(codePoint)) wronglyListed.push(codePoint.toString(16));
    }
    expect(wronglyListed).toEqual([]);
  });
});
