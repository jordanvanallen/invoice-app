import type { Cents } from '../types';
import { EXPENSE_CATEGORIES, EXPENSE_CATEGORY_LABELS } from './category';
import type { ExpenseCategory, ExpenseSummaryItemRow } from './types';

/** How much detail a breakdown shows: section totals, type totals, or every expense. */
export type ExpenseBreakdownLevel = 'sections' | 'types' | 'items';

export const EXPENSE_BREAKDOWN_LEVELS: readonly ExpenseBreakdownLevel[] = Object.freeze([
  'sections', 'types', 'items',
]);

export type ExpenseBreakdownSectionKey = ExpenseCategory | 'unsorted';

/** Section name for expenses on older reports that were never sorted into a section. */
export const UNSORTED_EXPENSES_LABEL = 'Older expenses, not sorted yet';

export interface ExpenseBreakdownItem {
  itemId: number;
  date: string;
  description: string;
  reportNumber: string;
  amountCents: Cents;
}

export interface ExpenseBreakdownGroup {
  /** null for the group of expenses with no type. */
  typeId: number | null;
  label: string;
  untyped: boolean;
  items: ExpenseBreakdownItem[];
  totalCents: Cents;
}

export interface ExpenseBreakdownSection {
  key: ExpenseBreakdownSectionKey;
  label: string;
  groups: ExpenseBreakdownGroup[];
  itemCount: number;
  totalCents: Cents;
}

export interface ExpenseBreakdown {
  sections: ExpenseBreakdownSection[];
  itemCount: number;
  totalCents: Cents;
  /** Expenses with no type, in any section. */
  untypedCount: number;
}

export interface ExpenseBreakdownLabels {
  /** Group name for expenses in a known section that have no type. */
  untyped: string;
}

const compareNames = (a: string, b: string) =>
  a.localeCompare(b, 'en', { numeric: true, sensitivity: 'base' });

const compareItems = (a: ExpenseBreakdownItem, b: ExpenseBreakdownItem) =>
  a.date.localeCompare(b.date) || compareNames(a.description, b.description) || a.itemId - b.itemId;

/**
 * Group summary rows by section, then by type, with exact integer-cent totals.
 * Vehicle and General/Admin always appear, even when empty; the unsorted section
 * appears only when an older report still has rows without a type. Within a
 * section, types are in name order and expenses with no type come last.
 */
export function buildExpenseBreakdown(
  rows: readonly ExpenseSummaryItemRow[],
  labels: ExpenseBreakdownLabels = { untyped: 'Other' },
): ExpenseBreakdown {
  const buckets = new Map<ExpenseBreakdownSectionKey, Map<number | null, ExpenseBreakdownGroup>>();
  const groupFor = (key: ExpenseBreakdownSectionKey, row: ExpenseSummaryItemRow): ExpenseBreakdownGroup => {
    let groups = buckets.get(key);
    if (!groups) {
      groups = new Map();
      buckets.set(key, groups);
    }
    // An unsorted row has no type by definition; a typed row always has a known section.
    const typeId = key === 'unsorted' ? null : row.typeId;
    let group = groups.get(typeId);
    if (!group) {
      group = {
        typeId,
        label: typeId === null ? labels.untyped : row.typeName,
        untyped: typeId === null,
        items: [],
        totalCents: 0,
      };
      groups.set(typeId, group);
    }
    return group;
  };

  for (const row of rows) {
    const group = groupFor(row.section ?? 'unsorted', row);
    group.items.push({
      itemId: row.itemId,
      date: row.itemDate,
      description: row.description,
      reportNumber: row.reportNumber,
      amountCents: row.amountCents,
    });
    group.totalCents += row.amountCents;
  }

  const section = (key: ExpenseBreakdownSectionKey, label: string): ExpenseBreakdownSection => {
    const groups = [...(buckets.get(key)?.values() ?? [])]
      .sort((a, b) => Number(a.untyped) - Number(b.untyped) || compareNames(a.label, b.label));
    for (const group of groups) group.items.sort(compareItems);
    return {
      key,
      label,
      groups,
      itemCount: groups.reduce((count, group) => count + group.items.length, 0),
      totalCents: groups.reduce((total, group) => total + group.totalCents, 0),
    };
  };

  const sections = EXPENSE_CATEGORIES.map((category) => section(category, EXPENSE_CATEGORY_LABELS[category]));
  if (buckets.has('unsorted')) sections.push(section('unsorted', UNSORTED_EXPENSES_LABEL));
  return {
    sections,
    itemCount: rows.length,
    totalCents: sections.reduce((total, entry) => total + entry.totalCents, 0),
    untypedCount: rows.filter((row) => row.typeId === null).length,
  };
}
