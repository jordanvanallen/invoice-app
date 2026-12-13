import { expect, test } from 'vitest';
import { isPrintShortcut } from './printShortcut';

const press = (key: string, held: Partial<Record<'metaKey' | 'ctrlKey' | 'altKey' | 'shiftKey', boolean>> = {}) => ({
  key, metaKey: false, ctrlKey: false, altKey: false, shiftKey: false, ...held,
});

test('Command-P and Control-P are Print', () => {
  expect(isPrintShortcut(press('p', { metaKey: true }))).toBe(true);
  expect(isPrintShortcut(press('P', { metaKey: true }))).toBe(true); // Caps Lock on
  expect(isPrintShortcut(press('p', { ctrlKey: true }))).toBe(true);
});

test('typing a p, or another shortcut that uses P, is not', () => {
  expect(isPrintShortcut(press('p'))).toBe(false);
  expect(isPrintShortcut(press('p', { metaKey: true, shiftKey: true }))).toBe(false);
  expect(isPrintShortcut(press('p', { metaKey: true, altKey: true }))).toBe(false);
  expect(isPrintShortcut(press('o', { metaKey: true }))).toBe(false);
});
