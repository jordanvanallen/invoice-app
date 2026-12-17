import type { Db } from './db';

/**
 * Work typed into an invoice or report that has not been locked yet. Lists of
 * locked documents (History, the year-end report, a backup's contents) leave it
 * out, so each of them says that it is there.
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

/**
 * Counts rows that hold something on documents still open for editing. A row the
 * editor added and nobody typed into is not work. `has` names the tables an older
 * backup may lack.
 */
export async function unlockedWork(
  db: Db,
  has: { expenses: boolean; mileage: boolean } = { expenses: true, mileage: true },
): Promise<UnlockedWork> {
  const [invoice] = await db.select<{ n: number }>(
    `SELECT COUNT(*) AS n
       FROM line_items li JOIN invoices i ON i.id = li.invoice_id
      WHERE i.status = 'draft'
        AND (TRIM(li.inspection_number) <> '' OR TRIM(li.client_name) <> ''
             OR TRIM(li.location) <> '' OR TRIM(li.vin8) <> '')`,
  );
  const [expense] = has.expenses
    ? await db.select<{ n: number; cents: number }>(
      `SELECT COUNT(*) AS n, COALESCE(SUM(ei.amount_cents), 0) AS cents
         FROM expense_items ei JOIN expense_reports er ON er.id = ei.expense_report_id
        WHERE er.status = 'draft'
          AND (TRIM(ei.description) <> '' OR ei.amount_cents > 0)`,
    )
    : [{ n: 0, cents: 0 }];
  const [mileage] = has.mileage
    ? await db.select<{ n: number; km: number }>(
      `SELECT COUNT(*) AS n,
              COALESCE(SUM(CASE WHEN mt.end_odometer_km >= mt.start_odometer_km
                                THEN mt.end_odometer_km - mt.start_odometer_km ELSE 0 END), 0) AS km
         FROM mileage_trips mt JOIN mileage_reports mr ON mr.id = mt.mileage_report_id
        WHERE mr.status = 'draft'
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
