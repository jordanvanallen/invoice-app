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

/**
 * The `size` for a box that should be as long as the name in it, within reason: the row it is
 * in then gives a long name a line to itself rather than cutting it off beside its buttons.
 */
export function nameSize(name: string): number {
  return Math.min(80, Math.max(14, name.length + 2));
}
