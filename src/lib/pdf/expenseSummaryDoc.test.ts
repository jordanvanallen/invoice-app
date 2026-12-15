import { describe, expect, test } from 'vitest';
import { buildExpenseSummaryDoc, type ExpenseSummaryInput } from './expenseSummaryDoc';

function collectText(node: unknown, out: string[] = []): string[] {
  if (typeof node === 'string') out.push(node);
  else if (Array.isArray(node)) node.forEach((value) => collectText(value, out));
  else if (node && typeof node === 'object') {
    for (const [key, value] of Object.entries(node)) {
      if (key === 'style' || key === 'id') continue; // names, not printed text
      if (key === 'text' && (typeof value === 'string' || typeof value === 'number')) out.push(String(value));
      else collectText(value, out);
    }
  }
  return out;
}

export const expenseSummaryInput: ExpenseSummaryInput = {
  rangeLabel: 'July 1, 2026 – July 31, 2026',
  preparedOn: '2026-07-21',
  businessName: 'Jane Tester',
  reports: [{
    id: 1,
    reportNumber: '4-2026',
    reportDate: '2026-07-15',
    totalCents: 7_500,
    status: 'finalized',
  }],
  items: [{
    reportId: 1,
    reportNumber: '4-2026',
    reportDate: '2026-07-15',
    itemId: 10,
    itemDate: '2026-06-30',
    position: 0,
    category: 'general',
    section: 'general',
    sectionLocked: true,
    typeId: null,
    typeName: '',
    description: 'Fuel',
    amountCents: 7_500,
  }],
};

describe('expense summary document', () => {
  test('shows the frozen range, distinct report count, total, and item detail', () => {
    const text = collectText(buildExpenseSummaryDoc(expenseSummaryInput));

    expect(text).toEqual(expect.arrayContaining([
      'Expense Summary',
      'July 1, 2026 – July 31, 2026',
      'Reports',
      '1',
      'Total expenses',
      '$75.00',
      'Jun 30, 2026',
      'Fuel',
      '4-2026',
    ]));
  });

  test('counts reports rather than item rows', () => {
    const text = collectText(buildExpenseSummaryDoc({
      ...expenseSummaryInput,
      items: [
        expenseSummaryInput.items[0],
        { ...expenseSummaryInput.items[0], itemId: 11, position: 1, description: 'Parking' },
      ],
    }));

    const reportsIndex = text.indexOf('Reports');
    expect(text[reportsIndex + 1]).toBe('1');
  });
});

describe('expense summary document sections and types', () => {
  const item = expenseSummaryInput.items[0];
  const input: ExpenseSummaryInput = {
    ...expenseSummaryInput,
    reports: [{ ...expenseSummaryInput.reports[0], totalCents: 137_436 }],
    items: [
      { ...item, itemId: 1, category: 'vehicle', section: 'vehicle', typeId: 2, typeName: 'Tires',
        itemDate: '2026-07-04', description: 'Four winter tires', amountCents: 116_400 },
      { ...item, itemId: 2, category: 'vehicle', section: 'vehicle', typeId: 1, typeName: 'Fuel',
        itemDate: '2026-07-08', description: 'Fuel fill-up', amountCents: 8_830 },
      { ...item, itemId: 3, category: 'vehicle', section: 'vehicle', typeId: null, typeName: '',
        itemDate: '2026-07-10', description: 'Car wash', amountCents: 2_200 },
      { ...item, itemId: 4, category: 'general', section: 'general', typeId: 9, typeName: 'Phone & internet',
        itemDate: '2026-07-01', description: 'Cell phone, July', amountCents: 6_500 },
      { ...item, itemId: 5, category: 'general', section: null, sectionLocked: false, typeId: null, typeName: '',
        itemDate: '2026-07-02', description: 'From an older report', amountCents: 3_506 },
    ],
  };

  test('totals Vehicle and General/Admin separately and adds up to the grand total', () => {
    const text = collectText(buildExpenseSummaryDoc({ ...input, level: 'sections' }));

    expect(text[text.indexOf('Vehicle expenses') + 1]).toBe('$1274.30');
    expect(text[text.indexOf('General/Admin expenses') + 1]).toBe('$65.00');
    expect(text[text.indexOf('Older expenses, not sorted yet') + 1]).toBe('$35.06');
    expect(text[text.indexOf('Total expenses') + 1]).toBe('$1374.36');
    // Section level stops at the section totals.
    expect(text).not.toContain('Tires');
    expect(text).not.toContain('Four winter tires');
  });

  test('the type level lists each type under its section, untyped expenses last as Other', () => {
    const text = collectText(buildExpenseSummaryDoc({ ...input, level: 'types' }));
    const byType = text.slice(text.indexOf('By type'));

    const labels = [
      'By type', 'Vehicle expenses', 'Fuel', 'Tires', 'Other', 'General/Admin expenses',
      'Phone & internet', 'Older expenses, not sorted yet', 'Total expenses',
    ];
    expect(byType.filter((entry) => labels.includes(entry))).toEqual(labels);
    expect(byType[byType.indexOf('Tires') + 1]).toBe('$1164.00');
    expect(byType[byType.indexOf('Other') + 1]).toBe('$22.00');
    expect(text).not.toContain('Four winter tires');
  });

  test('the item level lists every expense under its type with its report number', () => {
    const text = collectText(buildExpenseSummaryDoc(input));
    const tires = text.indexOf('Four winter tires');

    expect(text.slice(tires - 1, tires + 3)).toEqual(['Jul 4, 2026', 'Four winter tires', '4-2026', '$1164.00']);
    expect(text).toEqual(expect.arrayContaining([
      'Fuel fill-up', 'Car wash', 'Cell phone, July', 'From an older report',
      'Vehicle expenses total', 'General/Admin expenses total',
    ]));
    expect(text.some((entry) => entry.startsWith('Older expenses, not sorted yet: these are on reports'))).toBe(true);
  });
});
