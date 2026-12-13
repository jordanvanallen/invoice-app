/**
 * Bring a control into the middle of the view and put keyboard focus on it.
 *
 * `focus()` on its own scrolls only just far enough for the control to be
 * inside the scrolling area, which on the editor pages is underneath the
 * totals bar pinned to the bottom of the window. Asking for a smooth scroll
 * first does not help: the browser's own scroll for focus cancels it. So the
 * scroll is ours and the focus is told not to scroll.
 */
export function revealAndFocus(
  element: HTMLElement | null | undefined,
  focusTarget: HTMLElement | null | undefined = element,
): void {
  if (!element) return;
  const reduceMotion = typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
  element.scrollIntoView({ behavior: reduceMotion ? 'auto' : 'smooth', block: 'center' });
  focusTarget?.focus({ preventScroll: true });
}

/** The control to focus for a blocker: the element itself when it takes focus, else the first field inside it. */
export function focusableWithin(element: HTMLElement | null | undefined): HTMLElement | null {
  if (!element) return null;
  if (element.matches('input, button, select')) return element;
  return element.querySelector<HTMLElement>('input, button, select') ?? element;
}
