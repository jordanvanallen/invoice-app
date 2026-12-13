/**
 * Places for long runs of text to break, in any pdfmake document.
 *
 * pdfmake never breaks inside a run with no spaces (a reference number, a web
 * address). A column holding one is widened to fit it, pushing the columns
 * after it, amounts included, off the page.
 *
 * pdfmake does break between adjoining pieces of text, so a long run is handed
 * to it as a row of short pieces. Nothing is added to the text: what is
 * printed, and what is copied out of the finished PDF, is the run itself.
 * (An invisible zero-width space would also let it break, but Preview on the
 * Mac copies that out as a real space in the middle of a reference number.)
 */

/** A run of this many characters with no space in it is cut into pieces. */
const LONG_RUN = /\S{25,}/gu;
/** How many characters each piece of a long run holds. */
const PIECE_LENGTH = 12;

/**
 * `text` as the pieces pdfmake may break between: one piece when it holds no
 * long run. Joined together the pieces are always exactly `text`.
 */
export function breakablePieces(text: string): string[] {
  const pieces: string[] = [];
  let from = 0;
  for (const match of text.matchAll(LONG_RUN)) {
    const start = match.index;
    if (start > from) pieces.push(text.slice(from, start));
    const characters = Array.from(match[0]); // whole characters, never half of a surrogate pair
    for (let index = 0; index < characters.length; index += PIECE_LENGTH) {
      pieces.push(characters.slice(index, index + PIECE_LENGTH).join(''));
    }
    from = start + match[0].length;
  }
  if (pieces.length === 0) return [text];
  if (from < text.length) pieces.push(text.slice(from));
  return pieces;
}

/** Where pdfmake reads a bare string as text to print. */
const TEXT_KEYS = new Set(['text', 'content', 'stack', 'columns', 'body', 'ul', 'ol']);

/**
 * A copy of a pdfmake document definition in which all printed text can wrap.
 * Everything else (widths, styles, layout callbacks) is carried over as it is.
 */
export function withBreakableText<Doc>(doc: Doc): Doc {
  const copy = (node: unknown, printed: boolean): unknown => {
    if (typeof node === 'string') {
      if (!printed) return node;
      const pieces = breakablePieces(node);
      return pieces.length === 1 ? node : { text: pieces };
    }
    if (Array.isArray(node)) return node.map((entry) => copy(entry, printed));
    if (node === null || typeof node !== 'object') return node;
    return Object.fromEntries(
      Object.entries(node as Record<string, unknown>).map(([key, value]) => {
        if (key === 'text' && typeof value === 'string') {
          const pieces = breakablePieces(value);
          return [key, pieces.length === 1 ? value : pieces];
        }
        return [key, copy(value, TEXT_KEYS.has(key))];
      }),
    );
  };
  return copy(doc, false) as Doc;
}
