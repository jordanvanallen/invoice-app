import { expect, test } from 'vitest';
import { errorMessage } from './errorMessage';

test('reads the text of an Error, a plain string (as the native database rejects), or anything else', () => {
  expect(errorMessage(new Error('disk is full'))).toBe('disk is full');
  expect(errorMessage('Expected 1 row(s) affected; affected 0.')).toBe('Expected 1 row(s) affected; affected 0.');
  expect(errorMessage(42)).toBe('42');
});
