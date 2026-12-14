import { describe, expect, test } from 'vitest';
import { rememberScroll, returnTo, scrollOnArrival } from './scrollMemory';

describe('where a page opens', () => {
  test('at its top when it is opened afresh, wherever it was left', () => {
    rememberScroll('/history', 640);
    expect(scrollOnArrival('/history', false)).toBe(0);
  });

  test('where it was left when a Back button returns to it', () => {
    rememberScroll('/history', 640);
    returnTo('/history');
    expect(scrollOnArrival('/history', false)).toBe(640);
    // Once: opening it from the sidebar afterwards starts at the top again.
    expect(scrollOnArrival('/history', false)).toBe(0);
  });

  test('where it was left on the Back gesture', () => {
    rememberScroll('/expense-history', 300);
    expect(scrollOnArrival('/expense-history', true)).toBe(300);
  });

  test('at the top when the way back led somewhere else, or to a page never left', () => {
    rememberScroll('/history', 640);
    returnTo('/history');
    expect(scrollOnArrival('/clients', false)).toBe(0);
    // The intention to return is spent on the first arrival.
    expect(scrollOnArrival('/history', false)).toBe(0);
    expect(scrollOnArrival('/never-visited', true)).toBe(0);
  });
});
