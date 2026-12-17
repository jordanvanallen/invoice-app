import { describe, expect, test } from 'vitest';
import { createSqlJsDb } from './sqljs-adapter';
import { runMigrations } from './migrate';
import { validateBackup } from './restore';
import { MIGRATIONS } from './schema';
import { NOTHING_UNLOCKED, unlockedWork, unlockedWorkForNote } from './unlocked-repo';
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

  test('counts the report its page opens, the newest, and not an older one left behind it', async () => {
    const db = await neverLocked();
    await db.execute(
      "INSERT INTO expense_reports (id, year, status, report_date) VALUES (2, 2026, 'draft', '2026-12-16')",
    );
    await db.execute(
      "INSERT INTO expense_items (expense_report_id, position, category, date, description, amount_cents) VALUES (2, 0, 'general', '2026-12-16', 'Stamps', 250)",
    );
    await db.execute(
      "INSERT INTO mileage_reports (id, year, status, report_date) VALUES (2, 2026, 'draft', '2026-12-16')",
    );
    await db.execute(
      "INSERT INTO invoices (id, year, status, issue_date) VALUES (1, 2026, 'draft', '2026-12-01'), (2, 2026, 'draft', '2026-12-16')",
    );
    await db.execute(
      `INSERT INTO line_items (invoice_id, type, position, inspection_number, fee_cents) VALUES
         (1, 'completed', 0, 'OLD-1', 3800), (1, 'completed', 1, 'OLD-2', 3800), (2, 'completed', 0, 'NEW-1', 3800)`,
    );
    const work = await unlockedWork(db);
    expect(work.expenses).toBe(1);
    expect(work.expenseCents).toBe(250);
    expect(work.trips).toBe(0);
    expect(work.invoiceRows).toBe(1);
  });

  test('a field holding only spaces of any kind is blank, as it is to the editors', async () => {
    const db = await freshDb();
    await db.execute(
      "INSERT INTO expense_reports (id, year, status, report_date) VALUES (1, 2026, 'draft', '2026-12-16')",
    );
    await db.execute(
      "INSERT INTO expense_items (expense_report_id, position, category, date, description, amount_cents) VALUES (1, 0, 'general', '2026-12-16', ?, 0), (1, 1, 'general', '2026-12-16', ?, 0)",
      ['\u00a0\t \u2003', '\u00a0Stamps\u00a0'],
    );
    expect((await unlockedWork(db)).expenses).toBe(1);
  });

  test('an expense that only has its type chosen, and an invoice row that only has mileage, are work', async () => {
    const db = await freshDb();
    await db.execute(
      "INSERT INTO expense_reports (id, year, status, report_date) VALUES (1, 2026, 'draft', '2026-12-16')",
    );
    const [type] = await db.select<{ id: number }>("SELECT id FROM expense_types WHERE category = 'vehicle' LIMIT 1");
    await db.execute(
      "INSERT INTO expense_items (expense_report_id, position, category, date, description, amount_cents, type_id) VALUES (1, 0, 'vehicle', '2026-12-16', '', 0, ?)",
      [type.id],
    );
    await db.execute(
      "INSERT INTO invoices (id, year, status, issue_date) VALUES (1, 2026, 'draft', '2026-12-16')",
    );
    await db.execute(
      "INSERT INTO line_items (invoice_id, type, position, mileage_cents, fee_cents) VALUES (1, 'completed', 0, 1200, 3800)",
    );
    const work = await unlockedWork(db);
    expect(work.expenses).toBe(1);
    expect(work.invoiceRows).toBe(1);
    // The backup check counts the same in a current-version backup.
    const check = await validateBackup(db);
    expect(check.ok).toBe(true);
    expect(check.summary?.unlocked).toMatchObject({ expenses: 1, invoiceRows: 1 });
  });

  test('a count that cannot be read never stops a backup being restored, or a page being shown', async () => {
    const db = await neverLocked();
    const failing = {
      ...db,
      select: async (sql: string, params?: unknown[]) => {
        if (/FROM line_items li/.test(sql)) throw new Error('no such column: li.vin8');
        return db.select(sql, params);
      },
    } as typeof db;
    const check = await validateBackup(failing);
    expect(check.ok).toBe(true);
    expect(check.summary?.expenseReportCount).toBe(0);
    expect(check.summary?.unlocked).toBeNull();
    expect(await unlockedWorkForNote(failing)).toEqual(NOTHING_UNLOCKED);
    await expect(unlockedWork(failing)).rejects.toThrow(/vin8/);
  });

  test.each([1, 2, 3, 4, 5, 6, 7])('a version-%i backup says what was not locked in it', async (version) => {
    const db = await createSqlJsDb();
    for (const migration of MIGRATIONS.filter((entry) => entry.version <= version)) {
      for (const statement of migration.statements) await db.execute(statement);
      await db.execute(`PRAGMA user_version = ${migration.version}`);
    }
    await db.execute("INSERT INTO invoices (id, year, status, issue_date) VALUES (1, 2026, 'draft', '2026-12-16')");
    await db.execute(
      "INSERT INTO line_items (invoice_id, type, position, inspection_number, fee_cents) VALUES (1, 'completed', 0, 'A-1', 3800)",
    );
    if (version >= 4) {
      await db.execute(
        "INSERT INTO expense_reports (id, year, status, report_date) VALUES (1, 2026, 'draft', '2026-12-16')",
      );
      await db.execute(
        "INSERT INTO expense_items (expense_report_id, position, date, description, amount_cents) VALUES (1, 0, '2026-12-01', 'Fuel', 4500), (1, 1, '2026-12-02', 'Paper', 500)",
      );
    }
    if (version >= 7) {
      await db.execute(
        "INSERT INTO mileage_reports (id, year, status, report_date) VALUES (1, 2026, 'draft', '2026-12-16')",
      );
      await db.execute(
        "INSERT INTO mileage_trips (mileage_report_id, position, date, from_place, start_odometer_km, end_odometer_km) VALUES (1, 0, '2026-12-01', 'Home', 100, 150)",
      );
    }
    const check = await validateBackup(db);
    expect(check.ok).toBe(true);
    expect(check.summary?.unlocked).toEqual({
      invoiceRows: 1,
      expenses: version >= 4 ? 2 : 0,
      expenseCents: version >= 4 ? 5000 : 0,
      trips: version >= 7 ? 1 : 0,
      tripKm: version >= 7 ? 50 : 0,
    });
  });
});
