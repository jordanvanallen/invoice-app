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
