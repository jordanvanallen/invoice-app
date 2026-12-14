import { describe, expect, test } from 'vitest';
import { CLEAR_MARGIN, DOCK_MAX_SHARE, dockShouldPin, scrollToClear } from './dock';

describe('whether the totals bar is pinned to the bottom of the window', () => {
  test('pinned while it takes a modest share of the scrolling area', () => {
    expect(dockShouldPin(128, 760)).toBe(true);
    expect(dockShouldPin(189, 600)).toBe(true);
  });

  test('let go when it would cover a third of the window or more', () => {
    // 900×600 with Extra-large text: the expense bar is over 300px of 600.
    expect(dockShouldPin(309, 600)).toBe(false);
    expect(dockShouldPin(219, 600)).toBe(false);
    expect(dockShouldPin(600 * DOCK_MAX_SHARE + 1, 600)).toBe(false);
  });

  test('never pinned in an area with no height to measure', () => {
    expect(dockShouldPin(100, 0)).toBe(false);
  });
});

describe('scrolling a focused field clear of the totals bar', () => {
  const view = { viewTop: 0, dockTop: 400 };

  test('a field in plain view is left where it is', () => {
    expect(scrollToClear({ ...view, targetTop: 100, targetBottom: 150 })).toBe(0);
    expect(scrollToClear({ ...view, targetTop: CLEAR_MARGIN, targetBottom: 400 - CLEAR_MARGIN })).toBe(0);
  });

  test('a field under the bar is brought up above it, with a margin', () => {
    // Bottom at 430: 30 under the bar's top edge.
    expect(scrollToClear({ ...view, targetTop: 380, targetBottom: 430 })).toBe(30 + CLEAR_MARGIN);
  });

  test('a field touching the bar still gets its focus ring clear of it', () => {
    expect(scrollToClear({ ...view, targetTop: 350, targetBottom: 398 })).toBe(398 + CLEAR_MARGIN - 400);
  });

  test('a field above the top of the view is brought down into it', () => {
    expect(scrollToClear({ ...view, targetTop: -40, targetBottom: 10 })).toBe(-40 - CLEAR_MARGIN);
  });

  test('a field with a list too tall for the space keeps its top in view', () => {
    // The field starts at 100 and its opened list runs to 600: only 100 - margin can be given.
    expect(scrollToClear({ ...view, targetTop: 100, targetBottom: 600 })).toBe(100 - CLEAR_MARGIN);
  });

  test('the margin can be set', () => {
    expect(scrollToClear({ ...view, targetTop: 380, targetBottom: 430, margin: 0 })).toBe(30);
  });
});
