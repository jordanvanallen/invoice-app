import { describe, expect, test } from 'vitest';
import { get } from 'svelte/store';
import { dismissRoutineToast, dismissToast, showSaveToast, toast } from './toast';

describe('clearing the save toast out of the way', () => {
  test('a plain "Saved" toast goes', () => {
    showSaveToast({ fileName: 'Expense-Summary-All-Time.pdf', path: '/qa/Expense-Summary-All-Time.pdf', fellBack: false });
    dismissRoutineToast();
    expect(get(toast)).toBeNull();
  });

  test('one that reports a problem stays until it is dismissed or runs out', () => {
    showSaveToast({ fileName: 'Year-End-Report-2026.pdf', path: '/Downloads/Year-End-Report-2026.pdf', fellBack: true, problem: 'folder not found' });
    dismissRoutineToast();
    expect(get(toast)?.problem).toBe('folder not found');
    showSaveToast({ fileName: 'Year-End-Report-2026.pdf', path: null, fellBack: true, problem: 'disk full', failed: true });
    dismissRoutineToast();
    expect(get(toast)?.failed).toBe(true);
    dismissToast();
    expect(get(toast)).toBeNull();
  });

  test('nothing happens when there is no toast', () => {
    dismissRoutineToast();
    expect(get(toast)).toBeNull();
  });
});
