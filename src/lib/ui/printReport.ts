const ROOT_CLASS = 'print-root';
const BODY_CLASS = 'has-print-root';

/** Remove the copy left for printing, if any. Safe to call at any time. */
export function clearPrintRoot(doc: Document = document): void {
  doc.querySelectorAll(`body > .${ROOT_CLASS}`).forEach((node) => node.remove());
  doc.body.classList.remove(BODY_CLASS);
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
  win.addEventListener('afterprint', () => clearPrintRoot(doc), { once: true });
  try {
    await (win.print() as unknown);
  } catch (error) {
    clearPrintRoot(doc);
    throw error;
  }
}
