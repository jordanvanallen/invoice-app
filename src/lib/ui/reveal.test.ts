import { describe, expect, test, vi } from 'vitest';
import { focusableWithin, revealAndFocus } from './reveal';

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
