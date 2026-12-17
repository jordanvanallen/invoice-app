import { describe, expect, test } from 'vitest';
import { createSqlJsDb } from './sqljs-adapter';
import { runMigrations } from './migrate';
import { validateBackup } from './restore';
import { MIGRATIONS } from './schema';
import { NOTHING_UNLOCKED, unlockedWork } from './unlocked-repo';
import {
  anythingUnlocked, unlockedExpensesText, unlockedInvoiceText, unlockedTripsText,
} from '../unlocked';

async function freshDb() {
  const db = await createSqlJsDb();
  await runMigrations(db);
  return db;
}

/** Months of expenses and trips typed into one report each, neither ever locked. */
async function neverLocked() {
  const db = await freshDb();
  await db.execute(
    "INSERT INTO expense_reports (id, year, seq, status, report_date) VALUES (1, 2027, 1, 'draft', '2027-01-01')",
  );
  await db.execute(
    `INSERT INTO expense_items (expense_report_id, position, category, date, description, amount_cents) VALUES
       (1, 0, 'vehicle', '2026-11-05', 'Fuel', 6725),
       (1, 1, 'general', '2026-04-04', 'Printer paper', 1999),
       (1, 2, 'general', '2026-04-05', '', 500),
       (1, 3, 'general', '2026-12-16', '   ', 0)`,
  );
  await db.execute(
    "INSERT INTO mileage_reports (id, year, status, report_date) VALUES (1, 2026, 'draft', '2026-12-01')",
  );
  await db.execute(
    `INSERT INTO mileage_trips (mileage_report_id, position, date, from_place, to_place, purpose, start_odometer_km, end_odometer_km) VALUES
       (1, 0, '2026-04-07', 'Orangeville', 'Brampton', 'Inspections', 1000, 1188),
       (1, 1, '2026-04-10', 'Orangeville', 'Bolton', 'Inspections', 1188, 1208),
       (1, 2, '2026-04-11', 'Orangeville', '', '', 1208, NULL),
       (1, 3, '2026-12-16', '', '', '', NULL, NULL)`,
  );
  return db;
}

describe('work on documents that are not locked yet', () => {
  test('a database nobody has typed into has none', async () => {
    const work = await unlockedWork(await freshDb());
    expect(work).toEqual(NOTHING_UNLOCKED);
    expect(anythingUnlocked(work)).toBe(false);
    expect(unlockedExpensesText(work)).toBe('None');
    expect(unlockedTripsText(work)).toBe('None');
    expect(unlockedInvoiceText(work)).toBe('None');
  });

  test('counts every row that holds something, and no row left blank', async () => {
    const work = await unlockedWork(await neverLocked());
    expect(work).toEqual({ invoiceRows: 0, expenses: 3, expenseCents: 9224, trips: 3, tripKm: 208 });
    expect(anythingUnlocked(work)).toBe(true);
    expect(unlockedExpensesText(work)).toBe('3 expenses, $92.24');
    expect(unlockedTripsText(work)).toBe('3 trips, 208 km');
  });

  test('leaves out locked and cancelled reports, which their own lists show', async () => {
    const db = await neverLocked();
    await db.execute("UPDATE expense_reports SET status = 'finalized' WHERE id = 1");
    await db.execute("UPDATE mileage_reports SET status = 'void', seq = 1 WHERE id = 1");
    expect(await unlockedWork(db)).toEqual(NOTHING_UNLOCKED);
  });

  test('counts the rows typed into an invoice that is not locked', async () => {
    const db = await freshDb();
    await db.execute(
      "INSERT INTO invoices (id, year, status, issue_date) VALUES (1, 2026, 'draft', '2026-12-16')",
    );
    await db.execute(
      `INSERT INTO line_items (invoice_id, type, position, inspection_number, client_name, fee_cents) VALUES
         (1, 'completed', 0, 'A-1', 'Honda', 3800),
         (1, 'completed', 1, '', '', 3800)`,
    );
    const work = await unlockedWork(db);
    expect(work.invoiceRows).toBe(1);
    expect(unlockedInvoiceText(work)).toBe('1 row');
  });

  test('a backup whose reports were never locked says what it holds', async () => {
    const check = await validateBackup(await neverLocked());
    expect(check.ok).toBe(true);
    expect(check.summary?.expenseReportCount).toBe(0);
    expect(check.summary?.mileageReportCount).toBe(0);
    expect(check.summary?.unlocked).toEqual({
      invoiceRows: 0, expenses: 3, expenseCents: 9224, trips: 3, tripKm: 208,
    });
  });

  test.each([2, 3, 4, 5, 6, 7])('a version-%i backup is still summarised', async (version) => {
    const db = await createSqlJsDb();
    for (const migration of MIGRATIONS.filter((entry) => entry.version <= version)) {
      for (const statement of migration.statements) await db.execute(statement);
      await db.execute(`PRAGMA user_version = ${migration.version}`);
    }
    const check = await validateBackup(db);
    expect(check.ok).toBe(true);
    expect(check.summary?.unlocked).toEqual(NOTHING_UNLOCKED);
  });
});
