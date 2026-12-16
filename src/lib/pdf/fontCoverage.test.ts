import { describe, expect, test } from 'vitest';
import * as vfsModule from 'pdfmake/build/vfs_fonts';
import { readFileSync } from 'node:fs';
import {
  FALLBACK_FONT_FILES, PDF_FONT_RANGES, decodeRanges, encodeRanges, fontRuns, isSymbolInExtraFont, mainFontCovers, pdfFontCovers,
} from './fontCoverage';
import { CJK_FONT_COVERAGE, EMOJI_FONT_COVERAGE } from './fontCoverageData';

describe('which text a PDF can show', () => {
  test('English, French and the punctuation the reports use', () => {
    expect(pdfFontCovers('Year-End Report 2026 — Général/Admin: 1 234,56 $ “café” Noël façade')).toBe(true);
    expect(pdfFontCovers('Income before tax\n\tHST collected · 13% • € £ ™ №')).toBe(true);
    expect(pdfFontCovers('')).toBe(true);
  });

  test('Chinese, Japanese and Korean names, emoji, and the symbols those fonts add', () => {
    for (const text of ['李四 Auto', 'トヨタ', '현대', 'Paid 👍', 'Tyres ✓', 'Family 👨‍👩‍👧 · 🇨🇦 · 1️⃣ · ❤️ · 👍', '東京 → 大阪']) {
      expect(pdfFontCovers(text), text).toBe(true);
    }
  });

  test('not an emoji with a skin tone: it is drawn, but as the plain picture', () => {
    expect(pdfFontCovers('Paid 👍🏽')).toBe(false);
    expect(pdfFontCovers('👋🏿 🤝🏻')).toBe(false);
    // It still goes to the emoji font, tone and all, rather than come out as a box.
    expect(fontRuns('Paid 👍🏽')).toEqual([{ text: 'Paid ' }, { text: '👍🏽', font: 'PdfEmoji' }]);
  });

  test('which characters are symbols set in an extra font', () => {
    for (const symbol of ['☑', '✓', '★', '→', '①', '❤️']) expect(isSymbolInExtraFont(symbol), symbol).toBe(true);
    // Not what the main font draws, nor writing or picture emoji, which a line can always break between.
    for (const other of ['a', '—', '™', '北', 'ト', '현', '。', '👍', '🇨🇦', ' ']) expect(isSymbolInExtraFont(other), other).toBe(false);
  });

  test('not Arabic, Hebrew, Thai or Hindi, which no font here draws', () => {
    for (const text of ['شركة', 'מוסך', 'ร้านซ่อมรถ', 'गैराज', '李四 شركة']) {
      expect(pdfFontCovers(text), text).toBe(false);
    }
  });

  test('the main font alone: not once there is a Chinese character or an emoji', () => {
    expect(mainFontCovers('Général/Admin — “café” №')).toBe(true);
    expect(mainFontCovers('Line one\nLine two\ttabbed')).toBe(true);
    for (const text of ['李四 Auto', 'Paid 👍', 'Tyres ✓', 'Heart ❤️']) expect(mainFontCovers(text), text).toBe(false);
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

  test.each([
    ['PdfCjk' as const, CJK_FONT_COVERAGE],
    ['PdfEmoji' as const, EMOJI_FONT_COVERAGE],
  ])('the list for %s is the characters its font file holds', async (font, listed) => {
    // @ts-expect-error pdfmake's own font library, which ships no type declarations
    const fontkit = await import('fontkit').catch(() => null);
    if (!fontkit) return;
    const file = fontkit.create(readFileSync(`src-tauri/resources/fonts/${FALLBACK_FONT_FILES[font]}`)) as unknown as {
      characterSet: number[]; unitsPerEm: number; ascent: number; descent: number; lineGap: number;
    };
    const held = file.characterSet.filter((codePoint) => codePoint >= 0x20).sort((a, b) => a - b);
    // (If this fails after a font file was replaced, the first value is the new list.)
    expect(encodeRanges(held)).toBe(listed);
    // A line is as tall as the tallest font on it: these must stand no taller than the main font
    // (1900 above the line and 500 below, of 2048), or a row holding one would change the page.
    expect(file.ascent / file.unitsPerEm).toBeCloseTo(1900 / 2048, 3);
    expect(file.descent / file.unitsPerEm).toBeCloseTo(-500 / 2048, 3);
    expect(file.lineGap).toBe(0);
  });

  test('a list reads back as the ranges it was written from', () => {
    const codePoints = [0x20, 0x21, 0x22, 0x30, 0x4e00, 0x4e01, 0x1f600];
    expect(encodeRanges(codePoints)).toBe('w.2 d fdb.1 2br2');
    expect([...decodeRanges(encodeRanges(codePoints))]).toEqual([0x20, 0x22, 0x30, 0x30, 0x4e00, 0x4e01, 0x1f600, 0x1f600]);
  });
});

describe('text in the font that draws it', () => {
  test('ordinary text is one stretch in the main font', () => {
    expect(fontRuns('Fuel, 45.00 $ — “café”')).toEqual([{ text: 'Fuel, 45.00 $ — “café”' }]);
    expect(fontRuns('')).toEqual([{ text: '' }]);
  });

  test('each stretch names the font for it, and together they are the text', () => {
    const text = 'Fuel ⛽ 加油站 (東京) 현대 done';
    const runs = fontRuns(text);
    expect(runs).toEqual([
      { text: 'Fuel ' },
      { text: '⛽', font: 'PdfEmoji' },
      { text: ' ' },
      { text: '加油站', font: 'PdfCjk' },
      { text: ' (' },
      { text: '東京', font: 'PdfCjk' },
      { text: ') ' },
      { text: '현대', font: 'PdfCjk' },
      { text: ' done' },
    ]);
    expect(runs.map((run) => run.text).join('')).toBe(text);
  });

  test('an emoji made of several parts stays in one piece, in one font', () => {
    for (const emoji of ['👨‍👩‍👧', '🇨🇦', '1️⃣', '❤️', '👍🏽']) {
      expect(fontRuns(`a${emoji}b`), emoji).toEqual([{ text: 'a' }, { text: emoji, font: 'PdfEmoji' }, { text: 'b' }]);
    }
  });

  test('the space between two emoji is the main font\'s: the emoji font\'s is as wide as a picture', () => {
    expect(fontRuns('😀 👍')).toEqual([{ text: '😀', font: 'PdfEmoji' }, { text: ' ' }, { text: '👍', font: 'PdfEmoji' }]);
  });

  test('a digit, a copyright sign or a trade mark is not taken for an emoji', () => {
    expect(fontRuns('© 2026 Acme™ #1 *')).toEqual([{ text: '© 2026 Acme™ #1 *' }]);
  });

  test('what no font draws stays in the main font, as before', () => {
    expect(fontRuns('שלום')).toEqual([{ text: 'שלום' }]);
    expect(fontRuns('李 שלום')).toEqual([{ text: '李', font: 'PdfCjk' }, { text: ' שלום' }]);
  });
});
