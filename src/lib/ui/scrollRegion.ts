/**
 * Svelte action for a region that scrolls sideways only when its contents are
 * too wide. While it does, it can be reached with Tab and scrolled from the
 * keyboard; while everything fits, it is not a stop on the way.
 */
export function scrollRegion(node: HTMLElement): { destroy(): void } {
  if (typeof ResizeObserver === 'undefined') return { destroy() {} };
  const update = () => {
    if (node.scrollWidth > node.clientWidth + 1) node.tabIndex = 0;
    else node.removeAttribute('tabindex');
  };
  const sizes = new ResizeObserver(update);
  sizes.observe(node);
  if (node.firstElementChild) sizes.observe(node.firstElementChild);
  update();
  return { destroy: () => sizes.disconnect() };
}
