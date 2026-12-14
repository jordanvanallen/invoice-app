/** How long a smooth scroll started here is left alone by other scrolling (see ./dock). */
const REVEAL_MS = 700;
let revealedAt = -Infinity;

/** True while a scroll started by `revealAndFocus` may still be moving. */
export function revealUnderWay(now: number = performance.now()): boolean {
  return now - revealedAt < REVEAL_MS;
}

/**
 * Bring a control into the middle of the view and put keyboard focus on it.
 *
 * `focus()` on its own scrolls only just far enough for the control to be
 * inside the scrolling area, which on the editor pages is underneath the
 * totals bar pinned to the bottom of the window. Asking for a smooth scroll
 * first does not help: the browser's own scroll for focus cancels it. So the
 * scroll is ours and the focus is told not to scroll. ("The middle" is the
 * middle of what shows above the totals bar: the scrolling area's scroll
 * padding is the bar's height.)
 *
 * The control is also marked so that its focus ring shows. Focus given by a
 * script after a mouse click (the "Fix it" link) is not ringed by the browser
 * on a button, and a date field is a button.
 */
export function revealAndFocus(
  element: HTMLElement | null | undefined,
  focusTarget: HTMLElement | null | undefined = element,
): void {
  if (!element) return;
  const reduceMotion = typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
  revealedAt = typeof performance === 'undefined' ? 0 : performance.now();
  element.scrollIntoView({ behavior: reduceMotion ? 'auto' : 'smooth', block: 'center' });
  if (!focusTarget) return;
  focusTarget.classList?.add('revealed-focus');
  focusTarget.addEventListener?.('blur', () => focusTarget.classList.remove('revealed-focus'), { once: true });
  focusTarget.focus({ preventScroll: true });
}

let heldStillAt = -Infinity;

/**
 * Give focus back to a control without moving the page: the page is being
 * scrolled by the person, and must not be pulled back to the control. (Other
 * scrolling that follows focus, see ./dock, stands down for a moment too.)
 */
export function focusInPlace(element: HTMLElement | null | undefined): void {
  if (!element) return;
  heldStillAt = typeof performance === 'undefined' ? 0 : performance.now();
  element.focus({ preventScroll: true });
}

/** True just after `focusInPlace`. */
export function focusHeldInPlace(now: number = performance.now()): boolean {
  return now - heldStillAt < 300;
}

/** The control to focus for a blocker: the element itself when it takes focus, else the first field inside it. */
export function focusableWithin(element: HTMLElement | null | undefined): HTMLElement | null {
  if (!element) return null;
  if (element.matches('input, button, select')) return element;
  return element.querySelector<HTMLElement>('input, button, select') ?? element;
}
