import { describe, expect, test, vi } from 'vitest';
import { focusHeldInPlace, focusInPlace, focusableWithin, revealAndFocus, revealUnderWay } from './reveal';

/** Just enough of an element for the helper: no DOM is loaded in these tests. */
function element(tag: string, child: HTMLElement | null = null) {
  return {
    scrollIntoView: vi.fn(),
    focus: vi.fn(),
    matches: (selector: string) => selector.split(', ').includes(tag),
    querySelector: () => child,
  } as unknown as HTMLElement & { scrollIntoView: ReturnType<typeof vi.fn>; focus: ReturnType<typeof vi.fn> };
}

describe('bringing a field into view', () => {
  test('scrolls it to the middle and focuses it without a second scroll', () => {
    const input = element('input');
    revealAndFocus(input);
    expect(input.scrollIntoView).toHaveBeenCalledWith({ behavior: 'smooth', block: 'center' });
    // The browser's own scroll for focus would cancel ours and stop at the bottom edge, under the totals bar.
    expect(input.focus).toHaveBeenCalledWith({ preventScroll: true });
  });

  test('can scroll to one element and focus another, and does nothing with nothing', () => {
    const input = element('input');
    const row = element('div');
    revealAndFocus(row, input);
    expect(row.scrollIntoView).toHaveBeenCalled();
    expect(row.focus).not.toHaveBeenCalled();
    expect(input.focus).toHaveBeenCalledWith({ preventScroll: true });
    expect(() => revealAndFocus(null)).not.toThrow();
  });

  test('marks the field so its focus ring shows, until focus leaves it', () => {
    const classes = new Set<string>();
    const listeners: Record<string, () => void> = {};
    const button = {
      ...element('button'),
      classList: { add: (name: string) => classes.add(name), remove: (name: string) => classes.delete(name) },
      addEventListener: (type: string, listener: () => void) => { listeners[type] = listener; },
    } as unknown as HTMLElement;
    revealAndFocus(button);
    // A date field is a button: focused by a script after a mouse click, the browser gives it no ring.
    expect(classes.has('revealed-focus')).toBe(true);
    listeners.blur();
    expect(classes.has('revealed-focus')).toBe(false);
  });

  test('says a scroll is under way for a moment, so nothing else scrolls against it', () => {
    revealAndFocus(element('input'));
    const now = performance.now();
    expect(revealUnderWay(now)).toBe(true);
    expect(revealUnderWay(now + 5_000)).toBe(false);
  });

  test('can hand focus back without moving the page, and says so for a moment', () => {
    const field = element('button');
    focusInPlace(field);
    expect(field.focus).toHaveBeenCalledWith({ preventScroll: true });
    expect(field.scrollIntoView).not.toHaveBeenCalled();
    const now = performance.now();
    // Scrolling that follows focus (the totals bar's) stands down while this is true.
    expect(focusHeldInPlace(now)).toBe(true);
    expect(focusHeldInPlace(now + 1_000)).toBe(false);
    expect(() => focusInPlace(null)).not.toThrow();
  });

  test('finds the field inside a wrapper', () => {
    const select = element('select');
    const wrapper = element('div', select);
    expect(focusableWithin(wrapper)).toBe(select);
    expect(focusableWithin(select)).toBe(select);
    expect(focusableWithin(null)).toBeNull();
    const empty = element('div');
    expect(focusableWithin(empty)).toBe(empty);
  });
});
