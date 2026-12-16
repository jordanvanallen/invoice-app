import { wholeCharacters } from './breakableText';
import { CJK_FONT_COVERAGE, EMOJI_FONT_COVERAGE } from './fontCoverageData';

/**
 * The characters the PDFs' main font (Roboto) can draw, as inclusive
 * code-point ranges. Measured from the font itself; fontCoverage.test.ts
 * checks it still matches.
 */
export const PDF_FONT_RANGES: ReadonlyArray<readonly [number, number]> = [
  [0x20, 0x7e], [0xa0, 0x17f], [0x18f, 0x18f], [0x192, 0x192], [0x1a0, 0x1a1], [0x1af, 0x1b0],
  [0x1f0, 0x1f0], [0x1fa, 0x1ff], [0x218, 0x21b], [0x237, 0x237], [0x259, 0x259], [0x2bc, 0x2bc],
  [0x2c6, 0x2c7], [0x2c9, 0x2c9], [0x2d8, 0x2dd], [0x2f3, 0x2f3], [0x300, 0x301], [0x303, 0x303],
  [0x309, 0x309], [0x30f, 0x30f], [0x323, 0x323], [0x384, 0x38a], [0x38c, 0x38c], [0x38e, 0x3a1],
  [0x3a3, 0x3ce], [0x3d1, 0x3d2], [0x3d6, 0x3d6], [0x400, 0x486], [0x488, 0x513], [0x1e00, 0x1e01],
  [0x1e3e, 0x1e3f], [0x1e80, 0x1e85], [0x1e9e, 0x1e9e], [0x1ea0, 0x1ef9], [0x1f4d, 0x1f4d],
  [0x2000, 0x200b], [0x2010, 0x2011], [0x2013, 0x2015], [0x2017, 0x201e], [0x2020, 0x2022],
  [0x2025, 0x2027], [0x2030, 0x2030], [0x2032, 0x2033], [0x2039, 0x203a], [0x203c, 0x203c],
  [0x2044, 0x2044], [0x2070, 0x2070], [0x2074, 0x208e], [0x20a3, 0x20a4], [0x20a6, 0x20ac],
  [0x20b1, 0x20b1], [0x20b9, 0x20ba], [0x20bc, 0x20bd], [0x20c1, 0x20c1], [0x2105, 0x2105],
  [0x2113, 0x2113], [0x2116, 0x2116], [0x2122, 0x2122], [0x2126, 0x2126], [0x212e, 0x212e],
  [0x215b, 0x215e], [0x2202, 0x2202], [0x2206, 0x2206], [0x220f, 0x220f], [0x2211, 0x2212],
  [0x221a, 0x221a], [0x221e, 0x221e], [0x222b, 0x222b], [0x2248, 0x2248], [0x2260, 0x2260],
  [0x2264, 0x2265], [0x25a0, 0x25a0], [0x25ca, 0x25cb], [0x25cf, 0x25cf], [0xfb01, 0xfb04],
];

/** Line breaks, tabs and the other white space a PDF lays out rather than draws. */
const LAID_OUT = /[\s\p{Cc}]/u; // \s includes the line and paragraph separators

/**
 * The fonts a PDF can be set in. Text is in the main font wherever that can
 * draw it. What it cannot draw is looked for in the others, in this order:
 * Chinese, Japanese and Korean writing (and a good many symbols and arrows),
 * then emoji, which are printed in outline. They come with the app and are
 * loaded when a PDF first needs them (see ./fallbackFonts).
 */
export type PdfFont = 'Roboto' | FallbackFont;
export type FallbackFont = 'PdfCjk' | 'PdfEmoji';

/** The file each extra font is read from, among the app's resources. */
export const FALLBACK_FONT_FILES: Readonly<Record<FallbackFont, string>> = {
  PdfCjk: 'NotoSansCJKsc-Regular.otf',
  PdfEmoji: 'NotoEmoji-Regular.ttf',
};

/** Ranges of code points as a flat list: first, last, first, last, in order. */
type Ranges = ArrayLike<number>;

/** Read one of the lists in ./fontCoverageData. */
export function decodeRanges(encoded: string): Uint32Array {
  const tokens = encoded.split(' ');
  const ranges = new Uint32Array(tokens.length * 2);
  let last = -1;
  tokens.forEach((token, index) => {
    const [gap, length = '0'] = token.split('.');
    const first = last + 1 + parseInt(gap, 36);
    last = first + parseInt(length, 36);
    ranges[index * 2] = first;
    ranges[index * 2 + 1] = last;
  });
  return ranges;
}

/** The opposite of `decodeRanges`, for a sorted list of code points. */
export function encodeRanges(codePoints: readonly number[]): string {
  const tokens: string[] = [];
  let last = -1;
  for (let index = 0; index < codePoints.length; index += 1) {
    const first = codePoints[index];
    let end = first;
    while (codePoints[index + 1] === end + 1) { end += 1; index += 1; }
    const gap = (first - last - 1).toString(36);
    tokens.push(end === first ? gap : `${gap}.${(end - first).toString(36)}`);
    last = end;
  }
  return tokens.join(' ');
}

function within(ranges: Ranges, codePoint: number): boolean {
  let low = 0;
  let high = ranges.length / 2 - 1;
  while (low <= high) {
    const middle = (low + high) >> 1;
    if (codePoint < ranges[middle * 2]) high = middle - 1;
    else if (codePoint > ranges[middle * 2 + 1]) low = middle + 1;
    else return true;
  }
  return false;
}

const ROBOTO: Ranges = PDF_FONT_RANGES.flat();
let extra: Array<{ font: FallbackFont; ranges: Ranges }> | undefined;

/** The fonts in the order they are tried, each with a test for one code point. */
function fonts(): Array<{ font: PdfFont; ranges: Ranges }> {
  extra ??= [
    { font: 'PdfCjk', ranges: decodeRanges(CJK_FONT_COVERAGE) },
    { font: 'PdfEmoji', ranges: decodeRanges(EMOJI_FONT_COVERAGE) },
  ];
  return [{ font: 'Roboto', ranges: ROBOTO }, ...extra];
}

/**
 * The code points of one character (see `wholeCharacters`) that a font has to
 * hold for it to be drawn. Not white space, and not the variation selectors
 * that only say "as an emoji" or "as text": those are read together with the
 * character before them, whatever the font.
 */
function drawnCodePoints(character: string): number[] {
  const codePoints: number[] = [];
  for (const part of character) {
    if (LAID_OUT.test(part)) continue;
    const codePoint = part.codePointAt(0) ?? 0;
    if (codePoint >= 0xfe00 && codePoint <= 0xfe0f) continue;
    codePoints.push(codePoint);
  }
  return codePoints;
}

/**
 * The font one character is set in, and whether that font draws all of it.
 * A character is kept in one font: a flag, a family or a thumb with its skin
 * tone is several code points drawn as one picture, and an accent belongs
 * with its letter. Where no font holds all of it, it goes to the font that
 * draws its first part, so that much at least shows.
 */
function fontOf(character: string): { font: PdfFont; whole: boolean } {
  const codePoints = drawnCodePoints(character);
  if (codePoints.length === 0) return { font: 'Roboto', whole: true };
  const tried = fonts();
  for (const { font, ranges } of tried) {
    if (!codePoints.every((codePoint) => within(ranges, codePoint))) continue;
    // The emoji font has no colour: a hand with a skin tone is drawn as the plain hand, tone left out.
    return { font, whole: font !== 'PdfEmoji' || !codePoints.some((codePoint) => codePoint >= 0x1f3fb && codePoint <= 0x1f3ff) };
  }
  for (const { font, ranges } of tried) {
    if (within(ranges, codePoints[0])) return { font, whole: false };
  }
  return { font: 'Roboto', whole: false };
}

/** Text the main font draws all of: the usual case, answered without looking any further. */
const PLAIN = /^[\x20-\x7e\s]*$/;

/**
 * Whether every character of `text` will show in a PDF as it was typed.
 * False for Arabic, Hebrew, Thai, the Indian scripts and so on, and for the
 * rarer symbols none of the fonts hold: those come out as empty boxes. False
 * too for an emoji with a skin tone, which is drawn without it.
 */
export function pdfFontCovers(text: string): boolean {
  if (PLAIN.test(text)) return true;
  return wholeCharacters(text).every((character) => fontOf(character).whole);
}

/** Whether the main font alone draws all of `text`. */
export function mainFontCovers(text: string): boolean {
  if (PLAIN.test(text)) return true;
  for (const part of text) {
    if (!LAID_OUT.test(part) && !within(ROBOTO, part.codePointAt(0) ?? 0)) return false;
  }
  return true;
}

/**
 * Whether a character is a symbol set in one of the extra fonts: an arrow, a
 * tick, a ticked box, a star. Unlike the Chinese, Japanese and Korean
 * characters and the picture emoji, which a line may always be broken
 * between, pdfmake keeps such a symbol on the line with whatever it touches
 * (see `withRoomToBreak` in ./fallbackFonts).
 */
export function isSymbolInExtraFont(character: string): boolean {
  return (character.codePointAt(0) ?? 0) < CJK_FROM && fontOf(character).font !== 'Roboto';
}

/** Where the Chinese, Japanese and Korean blocks begin (CJK Radicals Supplement); emoji pictures come later still. */
const CJK_FROM = 0x2e80;

/** A stretch of text in one font. `font` is left out for the main font. */
export interface FontRun {
  text: string;
  font?: FallbackFont;
}

/**
 * `text` as stretches each set in one font, in order; joined, they are `text`
 * again. White space stays in the main font even between two emoji: a space
 * in the emoji font is as wide as a picture.
 */
export function fontRuns(text: string): FontRun[] {
  if (mainFontCovers(text)) return [{ text }];
  const runs: FontRun[] = [];
  for (const character of wholeCharacters(text)) {
    const { font } = fontOf(character);
    const last = runs[runs.length - 1];
    const sameFont = last !== undefined && (last.font ?? 'Roboto') === font;
    if (sameFont) last.text += character;
    else runs.push(font === 'Roboto' ? { text: character } : { text: character, font });
  }
  return runs;
}
