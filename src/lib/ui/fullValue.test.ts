import { describe, expect, test } from 'vitest';
import { showFullValueIfCut, withoutExample } from './fullValue';

const box = (value: string, scrollWidth: number, clientWidth: number) => {
  const input = { value, scrollWidth, clientWidth, title: 'stale' };
  showFullValueIfCut({ currentTarget: input } as unknown as MouseEvent);
  return input.title;
};

describe('a text box holding more than it shows', () => {
  test('shows all of it on hover while it is cut off', () => {
    expect(box('Northside Auto Auction & Remarketing Centre', 590, 256)).toBe('Northside Auto Auction & Remarketing Centre');
  });

  test('shows nothing extra when the whole value fits', () => {
    expect(box('Lakeview Motors', 140, 256)).toBe('');
  });
});

describe('the hint inside an Add box', () => {
  test('drops the example, which a narrow box would cut off mid-word', () => {
    expect(withoutExample('Add a client (e.g. Globex Finance Group)')).toBe('Add a client');
    expect(withoutExample('Add a general/admin type (e.g. Postage)')).toBe('Add a general/admin type');
  });

  test('leaves a label with no example alone', () => {
    expect(withoutExample('Add a location')).toBe('Add a location');
    expect(withoutExample('Add (new) client')).toBe('Add (new) client');
  });
});
