/**
 * Places for long runs of text to break, in any pdfmake document.
 *
 * pdfmake never breaks inside a run with no spaces (a reference number, a web
 * address). A column holding one is widened to fit it, pushing the columns
 * after it, amounts included, off the page. Such a run is given invisible
 * places to break (zero-width spaces), which change nothing when it fits.
 */

/** A run of this many characters with no space in it gets places to break. */
const LONG_RUN = /[^\s​]{25,}/gu;
/** The pieces a long run may be broken into, leaving its last piece whole. */
const RUN_PIECE = /([^\s​]{12})(?=[^\s​])/gu;

/** `text` with a place to break every twelve characters inside any long unbroken run. */
export function breakLongRuns(text: string): string {
  return text.replace(LONG_RUN, (run) => run.replace(RUN_PIECE, '$1​'));
}

/** Where pdfmake reads a bare string as text to print. */
const TEXT_KEYS = new Set(['text', 'content', 'stack', 'columns', 'body', 'ul', 'ol']);

/**
 * A copy of a pdfmake document definition in which all printed text can wrap.
 * Everything else (widths, styles, layout callbacks) is carried over as it is.
 */
export function withBreakableText<Doc>(doc: Doc): Doc {
  const copy = (node: unknown, printed: boolean): unknown => {
    if (typeof node === 'string') return printed ? breakLongRuns(node) : node;
    if (Array.isArray(node)) return node.map((entry) => copy(entry, printed));
    if (node === null || typeof node !== 'object') return node;
    return Object.fromEntries(
      Object.entries(node as Record<string, unknown>).map(([key, value]) => [key, copy(value, TEXT_KEYS.has(key))]),
    );
  };
  return copy(doc, false) as Doc;
}
