import { describe, expect, test } from 'vitest';
import { buildExpenseBreakdown } from './breakdown';
import type { ExpenseSummaryItemRow } from './types';

let nextId = 0;

const summaryRow = (over: Partial<ExpenseSummaryItemRow> = {}): ExpenseSummaryItemRow => {
  nextId += 1;
  return {
    reportId: 1, reportNumber: '1-2026', reportDate: '2026-07-15', itemId: nextId, itemDate: '2026-07-02',
    position: 0, category: 'vehicle', section: 'vehicle', sectionLocked: true,
    typeId: null, typeName: '', description: 'Expense', amountCents: 1_000,
    ...over,
  };
};

describe('expense breakdown', () => {
  test('groups by section, then type by name, with expenses that have no type last', () => {
    const breakdown = buildExpenseBreakdown([
      summaryRow({ typeId: 2, typeName: 'Tires', description: 'Winter tires', amountCents: 116_400 }),
      summaryRow({ description: 'Car wash', amountCents: 2_200 }),
      summaryRow({ typeId: 1, typeName: 'Fuel', itemDate: '2026-07-22', description: 'Fill-up B', amountCents: 9_365 }),
      summaryRow({ typeId: 1, typeName: 'Fuel', itemDate: '2026-07-08', description: 'Fill-up A', amountCents: 8_830 }),
      summaryRow({ category: 'general', section: 'general', typeId: 9, typeName: 'Phone & internet', amountCents: 6_500 }),
    ]);

    expect(breakdown.sections.map((section) => ({
      key: section.key,
      label: section.label,
      itemCount: section.itemCount,
      totalCents: section.totalCents,
      groups: section.groups.map((group) => `${group.label}:${group.totalCents}:${group.untyped}`),
    }))).toEqual([
      {
        key: 'vehicle', label: 'Vehicle expenses', itemCount: 4, totalCents: 136_795,
        groups: ['Fuel:18195:false', 'Tires:116400:false', 'Other:2200:true'],
      },
      {
        key: 'general', label: 'General/Admin expenses', itemCount: 1, totalCents: 6_500,
        groups: ['Phone & internet:6500:false'],
      },
    ]);
    expect(breakdown.totalCents).toBe(143_295);
    expect(breakdown.itemCount).toBe(5);
    expect(breakdown.untypedCount).toBe(1);
    // Inside a type, expenses run in date order.
    expect(breakdown.sections[0].groups[0].items.map((entry) => entry.description)).toEqual(['Fill-up A', 'Fill-up B']);
  });

  test('always shows Vehicle and General/Admin, and the unsorted section only when it has rows', () => {
    const empty = buildExpenseBreakdown([]);
    expect(empty.sections.map((section) => `${section.key}:${section.totalCents}`)).toEqual(['vehicle:0', 'general:0']);
    expect(empty).toMatchObject({ totalCents: 0, itemCount: 0, untypedCount: 0 });

    const withOlder = buildExpenseBreakdown([
      summaryRow({ category: 'general', section: null, sectionLocked: false, description: 'Old fuel', amountCents: 5_000 }),
      summaryRow({ category: 'general', section: null, sectionLocked: false, description: 'Old ink', amountCents: 1_250 }),
    ]);
    expect(withOlder.sections.map((section) => `${section.key}:${section.totalCents}`))
      .toEqual(['vehicle:0', 'general:0', 'unsorted:6250']);
    expect(withOlder.sections[2].label).toBe('Older expenses, not sorted yet');
    expect(withOlder.sections[2].groups).toHaveLength(1);
    expect(withOlder.untypedCount).toBe(2);
  });

  test('never splits on the stored category of an unsorted row', () => {
    // Older rows read back as 'general' by migration default; that is not a real section.
    const breakdown = buildExpenseBreakdown([
      summaryRow({ category: 'general', section: null, sectionLocked: false, amountCents: 5_000 }),
    ]);
    expect(breakdown.sections.find((section) => section.key === 'general')?.totalCents).toBe(0);
  });

  test('uses the caller’s name for expenses with no type', () => {
    const breakdown = buildExpenseBreakdown([summaryRow()], { untyped: 'No type yet' });
    expect(breakdown.sections[0].groups[0].label).toBe('No type yet');
  });

  test('every section total is the sum of its groups, and the grand total the sum of all rows', () => {
    const rows = Array.from({ length: 40 }, (_, index) => summaryRow({
      section: index % 3 === 0 ? 'general' : index % 7 === 0 ? null : 'vehicle',
      typeId: index % 7 === 0 ? null : (index % 4) + 1,
      typeName: `Type ${(index % 4) + 1}`,
      amountCents: 101 * (index + 1) + 7,
    }));
    const breakdown = buildExpenseBreakdown(rows);

    for (const section of breakdown.sections) {
      expect(section.totalCents).toBe(section.groups.reduce((total, group) => total + group.totalCents, 0));
      for (const group of section.groups) {
        expect(group.totalCents).toBe(group.items.reduce((total, entry) => total + entry.amountCents, 0));
      }
    }
    expect(breakdown.totalCents).toBe(rows.reduce((total, entry) => total + entry.amountCents, 0));
    expect(breakdown.sections.reduce((count, section) => count + section.itemCount, 0)).toBe(rows.length);
  });
});
