const ROOT_CLASS = 'print-root';
const BODY_CLASS = 'has-print-root';
const MEASURING_CLASS = 'measuring';

/** Remove the copy left for printing, if any. Safe to call at any time. */
export function clearPrintRoot(doc: Document = document): void {
  doc.querySelectorAll(`body > .${ROOT_CLASS}`).forEach((node) => node.remove());
  doc.body.classList.remove(BODY_CLASS);
}

/**
 * True for the WebKit webviews (the Mac app and Linux), false for the Windows
 * webview, which reports itself as Chrome/Edge as well as AppleWebKit.
 */
export function isWebKitEngine(userAgent: string): boolean {
  return /AppleWebKit/.test(userAgent) && !/Chrome|Chromium|Edg\//.test(userAgent);
}

/** A table this short is kept on one page with its heading rather than split. */
const KEEP_WHOLE_ROWS = 8;

/**
 * A row taller than this (CSS px at paper width; about half a Letter page) is
 * allowed to continue onto the next page. Kept whole, a row that does not fit
 * in what is left of a page moves to the next one and leaves its heading and
 * column labels behind at the foot of the page; a row taller than a page
 * cannot be kept whole at all.
 */
const TALL_ROW_PX = 430;
const TALL_ROW_CLASS = 'print-row-tall';
const LOOSE_KEEP_CLASS = 'print-keep-loose';

/**
 * WebKit ignores `break-inside: avoid` on table rows: at the end of a page it
 * prints the first lines of a long cell and carries the rest of the row to the
 * next page. It does keep a block-level table together, so each row of the
 * copy becomes a one-row table of its own, with the widths its columns had in
 * the real table so that the rows still line up.
 * A heading also moves into one block with the first rows of its table, so it
 * is never left alone at the foot of a page.
 *
 * Works on the copy under `.print-root` only. Any table it cannot measure is
 * left as an ordinary table.
 */
export function keepRowsWhole(root: HTMLElement): void {
  const doc = root.ownerDocument;
  root.classList.add(MEASURING_CLASS); // laid out off screen at paper width
  try {
    const measured = new Map<HTMLTableElement, Array<number | null>>();
    const tall = new Set<HTMLTableRowElement>();
    for (const table of Array.from(root.querySelectorAll('table'))) {
      const widths = fixedColumnWidths(table);
      if (!widths) continue;
      measured.set(table, widths);
      for (const tableRow of Array.from(table.rows)) {
        if (tableRow.getBoundingClientRect().height > TALL_ROW_PX) tall.add(tableRow);
      }
    }
    for (const [table, widths] of measured) {
      const rows = Array.from(table.rows);
      for (const tableRow of rows) {
        tableRow.classList.add('print-row');
        if (tall.has(tableRow)) tableRow.classList.add(TALL_ROW_CLASS);
        let column = 0;
        for (const tableCell of Array.from(tableRow.cells)) {
          const width = tableCell.colSpan === 1 ? widths[column] : null;
          if (width !== null && width !== undefined) tableCell.style.width = `${width}px`;
          column += tableCell.colSpan;
        }
      }
      table.classList.add('print-rows');

      const wrapper = table.parentElement;
      if (!wrapper?.parentElement) continue;
      const keep = doc.createElement('div');
      keep.className = 'print-keep';
      wrapper.parentElement.insertBefore(keep, wrapper);
      const heading = keep.previousElementSibling;
      if (heading?.tagName === 'H3') keep.appendChild(heading);
      const bodyRows = rows.filter((tableRow) => tableRow.parentElement?.tagName !== 'THEAD');
      const first = rows.slice(0, rows.length - bodyRows.length + 2);
      const kept = bodyRows.length <= KEEP_WHOLE_ROWS ? rows : first;
      // A block holding a tall row cannot be kept on one page. Letting it break
      // keeps the heading with the start of that row instead of stranding it.
      if (kept.some((tableRow) => tall.has(tableRow))) keep.classList.add(LOOSE_KEEP_CLASS);
      if (bodyRows.length <= KEEP_WHOLE_ROWS) {
        keep.appendChild(wrapper);
      } else {
        for (const tableRow of first) keep.appendChild(tableRow);
      }
    }
  } finally {
    root.classList.remove(MEASURING_CLASS);
  }
}

/**
 * The rendered width of each content-width column of a table, and null for a
 * column that takes the space left over. Null for the whole table when it
 * cannot be measured.
 */
function fixedColumnWidths(table: HTMLTableElement): Array<number | null> | null {
  const columns = Array.from(table.querySelectorAll('colgroup > col'));
  const reference = Array.from(table.rows).find((tableRow) => (
    tableRow.cells.length === columns.length && Array.from(tableRow.cells).every((tableCell) => tableCell.colSpan === 1)
  ));
  if (columns.length === 0 || !reference) return null;
  const widths = Array.from(reference.cells).map((tableCell) => tableCell.getBoundingClientRect().width);
  if (widths.some((width) => !(width > 0))) return null;
  // A table with no flexible column lets its first column take the slack.
  const flexible = columns.map((column) => column.classList.contains('fill'));
  if (!flexible.some(Boolean)) flexible[0] = true;
  return widths.map((width, index) => (flexible[index] ? null : Math.ceil(width)));
}

/**
 * Print one element on its own. A copy is placed directly under <body> and the
 * print stylesheet (app.css) hides everything else, so the sidebar and page
 * controls never reach paper and the app's fixed-height shell cannot clip the
 * printout to one page. The copy is invisible on screen and is removed once
 * printing ends; a webview that never reports the end leaves it harmlessly in
 * place until the next print or until the preview goes away.
 *
 * Resolves once printing has been handed to the system. On macOS the webview's
 * `window.print` is a native call that can be refused, so its result is awaited
 * and a failure is thrown for the caller to show.
 */
export async function printElement(element: HTMLElement, win: Window = window): Promise<void> {
  const doc = element.ownerDocument;
  clearPrintRoot(doc);
  const root = doc.createElement('div');
  root.className = ROOT_CLASS;
  root.setAttribute('aria-hidden', 'true');
  root.appendChild(element.cloneNode(true));
  doc.body.appendChild(root);
  doc.body.classList.add(BODY_CLASS);
  if (isWebKitEngine(win.navigator.userAgent)) {
    try {
      keepRowsWhole(root);
    } catch {
      // Print the tables as they are rather than not print at all.
    }
  }
  win.addEventListener('afterprint', () => clearPrintRoot(doc), { once: true });
  try {
    await (win.print() as unknown);
  } catch (error) {
    clearPrintRoot(doc);
    throw error;
  }
}
