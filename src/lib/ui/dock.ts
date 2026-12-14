import { focusHeldInPlace, revealUnderWay } from './reveal';

/**
 * The editors pin a totals bar ("dock") to the bottom of the scrolling area.
 * This keeps it from getting in the way:
 *
 * - A field that takes keyboard focus is scrolled clear of the bar, together
 *   with the list a combobox opens under it. The browser's own scroll for
 *   focus stops at the edge of the scrolling area, which is underneath the bar.
 * - The scrolling area is told the bar's height (`--dock-h`), so that anything
 *   scrolled into view lands above it.
 * - In a small window with large text the bar can be a third of the window or
 *   more. It is then let go: it sits at the end of the page like any other
 *   content, and nothing is covered.
 */

/** The share of the scrolling area's height a pinned bar may take. */
export const DOCK_MAX_SHARE = 0.34;
/** Space kept between a focused field and the bar, and the top of the view. */
export const CLEAR_MARGIN = 12;

export function dockShouldPin(dockHeight: number, viewHeight: number): boolean {
  return viewHeight > 0 && dockHeight <= viewHeight * DOCK_MAX_SHARE;
}

export interface ClearGeometry {
  targetTop: number;
  targetBottom: number;
  /** Top of the scrolling area. */
  viewTop: number;
  /** Top of the pinned bar: the bottom of what can be seen. */
  dockTop: number;
  margin?: number;
}

/**
 * How far to scroll (positive: further down the page) so the target is clear
 * of the bar and of the top of the view. When it cannot fit in the space
 * between them, its top is what is kept in view.
 */
export function scrollToClear({ targetTop, targetBottom, viewTop, dockTop, margin = CLEAR_MARGIN }: ClearGeometry): number {
  const aboveTop = targetTop - margin - viewTop;
  if (aboveTop < 0) return aboveTop;
  const underDock = targetBottom + margin - dockTop;
  if (underDock > 0) return Math.min(underDock, aboveTop);
  return 0;
}

/** The focused control, plus the list it has opened below itself (a combobox's options). */
function focusedRegion(target: HTMLElement): { top: number; bottom: number } {
  const own = target.getBoundingClientRect();
  const listId = target.getAttribute('aria-controls');
  const list = listId && target.getAttribute('aria-expanded') === 'true' ? document.getElementById(listId) : null;
  const opened = list?.getBoundingClientRect();
  return { top: own.top, bottom: opened && opened.height > 0 ? Math.max(own.bottom, opened.bottom) : own.bottom };
}

/** Svelte action for a totals bar inside the app's scrolling `<main>`. */
export function dock(node: HTMLElement): { destroy(): void } {
  const scroller = node.closest<HTMLElement>('main') ?? node.parentElement;
  if (!scroller || typeof ResizeObserver === 'undefined') return { destroy() {} };

  const pinned = () => !node.classList.contains('dock-loose');
  const measure = () => {
    const pin = dockShouldPin(node.offsetHeight, scroller.clientHeight);
    node.classList.toggle('dock-loose', !pin);
    scroller.style.setProperty('--dock-h', pin ? `${node.offsetHeight}px` : '0px');
  };
  const sizes = new ResizeObserver(measure);
  sizes.observe(node);
  sizes.observe(scroller);
  measure();

  let frame = 0;
  const keepClear = (target: HTMLElement) => {
    cancelAnimationFrame(frame);
    // After the frame: the browser has done its own scroll and an opened list is laid out.
    frame = requestAnimationFrame(() => {
      if (revealUnderWay() || focusHeldInPlace() || !target.isConnected) return;
      const region = focusedRegion(target);
      const view = scroller.getBoundingClientRect();
      const by = scrollToClear({
        targetTop: region.top,
        targetBottom: region.bottom,
        viewTop: view.top,
        // With the bar let go, what can be seen ends at the bottom of the scrolling area.
        dockTop: pinned() ? node.getBoundingClientRect().top : view.bottom,
      });
      if (by !== 0) scroller.scrollBy({ top: by });
    });
  };
  /** A field of the page itself: not the bar's own buttons, and not something in a dialog shown over the page. */
  const ofThePage = (target: EventTarget | null): target is HTMLElement => (
    target instanceof HTMLElement && !node.contains(target) && !target.closest('[role="dialog"], [role="alertdialog"], dialog')
  );
  const onFocusIn = (event: FocusEvent) => {
    const target = event.target;
    if (!ofThePage(target) || focusHeldInPlace()) return;
    // Only what was reached with the keyboard or by the app: a click is on something already in view.
    if (!target.matches(':focus-visible, .revealed-focus')) return;
    keepClear(target);
  };
  // A combobox's list grows and shrinks as its text is typed.
  const onInput = (event: Event) => {
    if (ofThePage(event.target) && event.target.getAttribute('aria-controls')) keepClear(event.target);
  };
  // ...and can be reopened from the keyboard (Arrow Down) with no typing and no change of focus.
  // A closed combobox does not name its list yet, so it is known by its role; the list is
  // looked for when the frame comes round, by which time it is there.
  const onKeydown = (event: KeyboardEvent) => {
    if (ofThePage(event.target) && event.target.matches('[role="combobox"], [aria-controls]')) keepClear(event.target);
  };
  scroller.addEventListener('focusin', onFocusIn);
  scroller.addEventListener('input', onInput);
  scroller.addEventListener('keydown', onKeydown);

  return {
    destroy() {
      cancelAnimationFrame(frame);
      sizes.disconnect();
      scroller.removeEventListener('focusin', onFocusIn);
      scroller.removeEventListener('input', onInput);
      scroller.removeEventListener('keydown', onKeydown);
      scroller.style.removeProperty('--dock-h');
    },
  };
}

/**
 * A message has appeared in the totals bar. When the bar is not pinned it may
 * be off screen at the end of the page, so bring it into view.
 */
export function showDockMessage(): void {
  if (typeof requestAnimationFrame === 'undefined') return;
  // Two frames: the message is drawn in the first, and the bar, now taller, may only then be
  // measured and let go. A pinned bar is in view already, so for it this does nothing.
  requestAnimationFrame(() => requestAnimationFrame(() => {
    const bar = document.querySelector<HTMLElement>('.dock');
    (bar?.querySelector<HTMLElement>('[role="alert"]') ?? bar)?.scrollIntoView({ block: 'nearest' });
  }));
}
