import type { Db } from './db';

/**
 * Work typed into the invoice or report that is open for editing and has not been
 * locked yet. Lists of locked documents (History, the year-end report, a backup's
 * contents) leave it out, so each of them says that it is there.
 */
export interface UnlockedWork {
  invoiceRows: number;
  expenses: number;
  expenseCents: number;
  trips: number;
  tripKm: number;
}

export const NOTHING_UNLOCKED: UnlockedWork = Object.freeze({
  invoiceRows: 0, expenses: 0, expenseCents: 0, trips: 0, tripKm: 0,
});

/** What an older backup may lack: the expense tables, the mileage tables, expense types. */
export interface UnlockedSchema {
  expenses: boolean;
  mileage: boolean;
  types: boolean;
}

const CURRENT_SCHEMA: UnlockedSchema = { expenses: true, mileage: true, types: true };

/**
 * Counts the rows that hold something on the newest unlocked invoice, expense
 * report and mileage report: the ones their pages open. A row the editor added
 * and nobody typed into is not work; its date and its fee are filled in for it,
 * so neither counts on its own.
 */
export async function unlockedWork(db: Db, has: UnlockedSchema = CURRENT_SCHEMA): Promise<UnlockedWork> {
  const [invoice] = await db.select<{ n: number }>(
    `SELECT COUNT(*) AS n
       FROM line_items li
      WHERE li.invoice_id = (SELECT id FROM invoices WHERE status = 'draft' ORDER BY id DESC LIMIT 1)
        AND (TRIM(li.inspection_number) <> '' OR TRIM(li.client_name) <> ''
             OR TRIM(li.location) <> '' OR TRIM(li.vin8) <> '' OR li.mileage_cents > 0)`,
  );
  const [expense] = has.expenses
    ? await db.select<{ n: number; cents: number }>(
      `SELECT COUNT(*) AS n, COALESCE(SUM(ei.amount_cents), 0) AS cents
         FROM expense_items ei
        WHERE ei.expense_report_id =
              (SELECT id FROM expense_reports WHERE status = 'draft' ORDER BY id DESC LIMIT 1)
          AND (TRIM(ei.description) <> '' OR ei.amount_cents > 0${has.types ? ' OR ei.type_id IS NOT NULL' : ''})`,
    )
    : [{ n: 0, cents: 0 }];
  const [mileage] = has.mileage
    ? await db.select<{ n: number; km: number }>(
      `SELECT COUNT(*) AS n,
              COALESCE(SUM(CASE WHEN mt.end_odometer_km >= mt.start_odometer_km
                                THEN mt.end_odometer_km - mt.start_odometer_km ELSE 0 END), 0) AS km
         FROM mileage_trips mt
        WHERE mt.mileage_report_id =
              (SELECT id FROM mileage_reports WHERE status = 'draft' ORDER BY id DESC LIMIT 1)
          AND (TRIM(mt.from_place) <> '' OR TRIM(mt.to_place) <> '' OR TRIM(mt.purpose) <> ''
               OR mt.start_odometer_km IS NOT NULL OR mt.end_odometer_km IS NOT NULL)`,
    )
    : [{ n: 0, km: 0 }];
  return {
    invoiceRows: invoice?.n ?? 0,
    expenses: expense?.n ?? 0,
    expenseCents: expense?.cents ?? 0,
    trips: mileage?.n ?? 0,
    tripKm: mileage?.km ?? 0,
  };
}

/**
 * The same count for a page whose own content does not depend on it: if it cannot
 * be read, the page shows what it always showed, without the note.
 */
export async function unlockedWorkForNote(db: Db): Promise<UnlockedWork> {
  try {
    return await unlockedWork(db);
  } catch {
    return NOTHING_UNLOCKED;
  }
}
