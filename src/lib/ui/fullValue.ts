/**
 * For a text box that can hold more than it shows (a long client name in a
 * narrow column): while its text is cut off, hovering shows all of it.
 * Use as the box's `onmouseenter`.
 */
export function showFullValueIfCut(event: MouseEvent): void {
  const input = event.currentTarget as HTMLInputElement;
  input.title = input.scrollWidth > input.clientWidth ? input.value : '';
}

/** "Add a client (e.g. Globex Finance Group)" without the example, which a narrow box cuts off mid-word. */
export function withoutExample(label: string): string {
  return label.replace(/\s*\(e\.g\.[^)]*\)\s*$/, '');
}

let ruler: CanvasRenderingContext2D | null | undefined;

/**
 * Svelte action for a text box in a wrapping row: the box starts as wide as
 * the text in it. The row can then tell whether a name and the buttons beside
 * it fit on one line, and gives a long name a line to itself instead of
 * cutting it off (a box's own default width is the same whatever it holds).
 * Pass the text as the action's argument so it is measured again when it changes.
 */
export function fitToText(node: HTMLInputElement, _text?: string): { update(text?: string): void; destroy(): void } {
  const measure = () => {
    if (typeof document === 'undefined') return;
    if (ruler === undefined) ruler = document.createElement('canvas').getContext('2d');
    if (!ruler) return;
    const style = getComputedStyle(node);
    ruler.font = `${style.fontStyle} ${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
    const edges = ['paddingLeft', 'paddingRight', 'borderLeftWidth', 'borderRightWidth'] as const;
    const around = edges.reduce((sum, edge) => sum + (parseFloat(style[edge]) || 0), 0);
    // A little over, so that the last letter is never touching the edge.
    node.style.flexBasis = `${Math.ceil(ruler.measureText(node.value).width + around + 6)}px`;
  };
  measure();
  node.addEventListener('input', measure);
  // The text size setting and the app's font arriving both change what the text measures.
  const sizes = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(measure);
  sizes?.observe(node);
  void document.fonts?.ready.then(measure);
  return {
    update: () => { queueMicrotask(measure); },
    destroy() {
      node.removeEventListener('input', measure);
      sizes?.disconnect();
    },
  };
}
