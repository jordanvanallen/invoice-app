import { breakablePieces, wholeCharacters, withBreakableText, withPrintedText } from './breakableText';
import { FALLBACK_FONT_FILES, fontRuns, isSymbolInExtraFont, mainFontCovers, type FallbackFont } from './fontCoverage';

/**
 * Text the PDFs' main font cannot draw: a client's name in Chinese, a
 * description in Japanese or Korean, an emoji. Left alone it comes out as a
 * row of empty boxes. Each such stretch is set in a font that can draw it
 * (see `fontRuns`), and those fonts, which are large, are read from the app's
 * resources the first time a PDF needs one.
 */

/**
 * A copy of a pdfmake document definition ready to be made into a PDF: all
 * printed text can wrap (see ./breakableText), and each stretch the main font
 * cannot draw names the font that can. `fonts` lists the extra fonts it names.
 *
 * With `mainFontOnly`, no other font is named: what the main font cannot draw
 * is left to come out as boxes. For a PDF that has to be made although a font
 * could not be read (pdfmake refuses a document naming a font it does not have).
 */
export function printable<Doc>(doc: Doc, mainFontOnly = false): { doc: Doc; fonts: FallbackFont[] } {
  if (mainFontOnly) return { doc: withBreakableText(doc), fonts: [] };
  const fonts = new Set<FallbackFont>();
  /** Text as pieces that can wrap, each stretch in its font. */
  const inFonts = (text: string): unknown[] => breakablePieces(text).flatMap((piece) => fontRuns(piece).map((run) => {
    if (run.font === undefined) return run.text;
    fonts.add(run.font);
    return { text: run.text, font: run.font };
  }));
  const copy = withPrintedText(doc, (text) => {
    // The usual case: nothing but the main font, exactly as before there were others.
    if (mainFontCovers(text)) return breakablePieces(text);
    const pieces: unknown[] = [];
    let from = 0;
    for (const run of text.matchAll(UNSPACED)) {
      const spaced = withRoomToBreak(run[0]);
      if (!spaced) continue;
      if (run.index > from) pieces.push(...inFonts(text.slice(from, run.index)));
      for (const part of spaced) pieces.push(...(part === BREAK_HERE ? [BREAK_HERE] : inFonts(part)));
      from = run.index + run[0].length;
    }
    if (from === 0) return inFonts(text);
    return from < text.length ? [...pieces, ...inFonts(text.slice(from))] : pieces;
  });
  // A header or footer written as a function is only made when its page is: make one now, to
  // learn which fonts it needs before the PDF is started.
  for (const key of ['header', 'footer'] as const) {
    const build = (copy as Record<string, unknown> | null)?.[key];
    if (typeof build !== 'function') continue;
    try { build(1, 1, { width: 612, height: 792 }); } catch { /* it will say so again when pdfmake calls it */ }
  }
  return { doc: copy, fonts: [...fonts] };
}

/** A stretch of text with no white space in it. */
const UNSPACED = /\S+/gu;
/** Up to this many characters, such a stretch is left to pdfmake: it is no wider than the narrowest column. */
const SHORT_STRETCH = 6;
/** A place where a line may be broken, taking no room: a zero-width space, which the main font has. */
const BREAK_HERE = '\u200b';

/**
 * A long stretch of text with symbols from the extra fonts in it (ticked
 * boxes, arrows, stars), as parts with a `BREAK_HERE` on each side of every
 * such symbol. Undefined for any other stretch, which needs no help.
 *
 * pdfmake never breaks a line between two symbols, or between a symbol and a
 * letter: a run of them is one word to it, and a column is made wide enough
 * for its longest word. These symbols are twice the width of a letter, so ten
 * ticked boxes were enough to push the columns after them off the sheet; and
 * symbols from two fonts, turn about, ran straight on past the end of the line.
 *
 * (The zero-width space is the one thing added to any text. Preview copies it
 * out as a space, which is why the long runs in ./breakableText do without it;
 * between the symbols of such a stretch it does no harm.)
 */
function withRoomToBreak(stretch: string): string[] | undefined {
  const characters = wholeCharacters(stretch);
  if (characters.length <= SHORT_STRETCH || !characters.some(isSymbolInExtraFont)) return undefined;
  // The symbols each on their own, the letters between them together...
  const parts: string[] = [];
  let lastWasSymbol = true;
  for (const character of characters) {
    const symbol = isSymbolInExtraFont(character);
    if (symbol || lastWasSymbol) parts.push(character);
    else parts[parts.length - 1] += character;
    lastWasSymbol = symbol;
  }
  // ...and a place to break between every two.
  return parts.flatMap((part, index) => (index === 0 ? [part] : [BREAK_HERE, part]));
}

/** The part of pdfmake this module uses. */
export interface FontRegistry {
  virtualfs: { existsSync(name: string): boolean; writeFileSync(name: string, content: Uint8Array): void };
  addFonts(fonts: Record<string, Record<'normal' | 'bold' | 'italics' | 'bolditalics', string>>): void;
}

/** The folder, among the app's resources, that holds the font files (see `bundle.resources` in tauri.conf.json). */
export const FONT_FOLDER = 'pdf-fonts';

/** The app's file access, loaded when a font is first read (most PDFs never need one). */
let fileAccess: Promise<[typeof import('@tauri-apps/plugin-fs'), typeof import('@tauri-apps/api/path')]> | undefined;

async function readFromTheApp(file: string): Promise<Uint8Array> {
  fileAccess ??= Promise.all([import('@tauri-apps/plugin-fs'), import('@tauri-apps/api/path')]);
  const [{ readFile }, { BaseDirectory }] = await fileAccess;
  return readFile(`${FONT_FOLDER}/${file}`, { baseDir: BaseDirectory.Resource });
}

/** Fonts being read, or already read, for each pdfmake. A font is read once and kept for the session. */
const loading = new WeakMap<FontRegistry, Map<FallbackFont, Promise<void>>>();

/**
 * Make the named fonts known to pdfmake, reading each the first time it is
 * asked for. False when one could not be read (outside the app, or the file
 * is missing). The next PDF tries again.
 */
export async function provideFonts(
  registry: FontRegistry,
  fonts: readonly FallbackFont[],
  read: (file: string) => Promise<Uint8Array> = readFromTheApp,
): Promise<boolean> {
  let known = loading.get(registry);
  if (!known) loading.set(registry, known = new Map());
  const reading = known;
  const provided = await Promise.all(fonts.map(async (font) => {
    let ready = reading.get(font);
    if (!ready) {
      const file = FALLBACK_FONT_FILES[font];
      ready = (async () => {
        if (!registry.virtualfs.existsSync(file)) registry.virtualfs.writeFileSync(file, await read(file));
        // One weight: where the text around it is bold or slanted, these characters are not.
        registry.addFonts({ [font]: { normal: file, bold: file, italics: file, bolditalics: file } });
      })();
      reading.set(font, ready);
    }
    try {
      await ready;
      return true;
    } catch {
      if (reading.get(font) === ready) reading.delete(font);
      return false;
    }
  }));
  return provided.every(Boolean);
}
