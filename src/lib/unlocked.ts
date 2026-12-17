import type { UnlockedWork } from './db/unlocked-repo';
import { formatDollars } from './money';
import { formatKm } from './mileage/odometer';

const count = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** "62 expenses, $6213.76", or "None". */
export function unlockedExpensesText(work: UnlockedWork): string {
  return work.expenses === 0
    ? 'None'
    : `${count(work.expenses, 'expense', 'expenses')}, ${formatDollars(work.expenseCents)}`;
}

/** "92 trips, 11,259 km", or "None". */
export function unlockedTripsText(work: UnlockedWork): string {
  return work.trips === 0
    ? 'None'
    : `${count(work.trips, 'trip', 'trips')}, ${formatKm(work.tripKm)}`;
}

/** "12 rows", or "None". */
export function unlockedInvoiceText(work: UnlockedWork): string {
  return work.invoiceRows === 0 ? 'None' : count(work.invoiceRows, 'row', 'rows');
}

export function anythingUnlocked(work: UnlockedWork): boolean {
  return work.invoiceRows > 0 || work.expenses > 0 || work.trips > 0;
}
