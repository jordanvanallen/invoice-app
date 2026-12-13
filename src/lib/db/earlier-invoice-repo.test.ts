import { describe, expect, test } from 'vitest';
import { createSqlJsDb } from './sqljs-adapter';
import { runMigrations } from './migrate';
import {
  firstTrackedSeq,
  listEarlierInvoices,
  listEarlierInvoicesForYear,
  saveEarlierInvoices,
} from './earlier-invoice-repo';
import { createDraft, finalizeInvoice, peekNextSeq, saveDraft, voidInvoice } from './invoice-repo';
import { earlierInvoiceCeiling, takenSeqs } from './numbering-repo';
import type { Db } from './db';
import type { LineItem } from '../types';

async function freshDb() {
  const db = await createSqlJsDb();
  await runMigrations(db);
  return db;
}

function line(inspectionNumber: string, vin8: string): LineItem {
  return {
    type: 'completed', position: 0, inspectionNumber, clientId: null, clientName: 'Acme Lease Corp',
    locationId: null, location: 'Maplewood', date: '2026-06-01', vin8, mileageCents: 0,
    mileageApproverId: null, mileageApproverName: '', mileageApprovalDate: '', feeCents: 3800,
  };
}

let identifier = 0;

/** A 2026 draft with one valid row and, optionally, a chosen invoice number. */
async function draft(db: Db, seq: number | null): Promise<number> {
  identifier += 1;
  const header = { year: 2026, issueDate: '2026-06-01', periodStart: '2026-06-01', periodEnd: '2026-06-01' };
  const id = await createDraft(db, header);
  await saveDraft(db, id, {
    ...header, seq, lines: [line(`R-${identifier}`, `VIN${String(identifier).padStart(5, '0')}`)],
  });
  return id;
}

async function invoiceNumbered(db: Db, seq: number): Promise<number> {
  const id = await draft(db, seq);
  await finalizeInvoice(db, id);
  return id;
}

describe('saving earlier invoices', () => {
  test('stores the entered amount with its worked-out tax and total', async () => {
    const db = await freshDb();
    await invoiceNumbered(db, 10);

    const saved = await saveEarlierInvoices(db, 2026, [
      { seq: 2, issueDate: '', subtotalCents: 121600 },
      { seq: 1, issueDate: '2026-01-23', subtotalCents: 133000 },
    ], 1300);

    expect(saved.map(({ id: _id, ...invoice }) => invoice)).toEqual([
      {
        year: 2026, seq: 1, issueDate: '2026-01-23',
        subtotalCents: 133000, taxRateBp: 1300, taxCents: 17290, totalCents: 150290,
      },
      {
        year: 2026, seq: 2, issueDate: '',
        subtotalCents: 121600, taxRateBp: 1300, taxCents: 15808, totalCents: 137408,
      },
    ]);
    expect(await listEarlierInvoicesForYear(db, 2026)).toEqual(saved);
  });

  test('replaces the year: removed rows go, other years stay', async () => {
    const db = await freshDb();
    await saveEarlierInvoices(db, 2025, [{ seq: 1, issueDate: '', subtotalCents: 500 }], 1300);
    await saveEarlierInvoices(db, 2026, [
      { seq: 1, issueDate: '', subtotalCents: 1000 },
      { seq: 2, issueDate: '', subtotalCents: 2000 },
    ], 1300);

    await saveEarlierInvoices(db, 2026, [{ seq: 2, issueDate: '2026-02-06', subtotalCents: 2000 }], 1300);

    expect((await listEarlierInvoices(db)).map(({ year, seq, issueDate }) => ({ year, seq, issueDate })))
      .toEqual([
        { year: 2026, seq: 2, issueDate: '2026-02-06' },
        { year: 2025, seq: 1, issueDate: '' },
      ]);
  });

  test('keeps the saved tax for an unchanged amount and re-taxes only a changed one', async () => {
    const db = await freshDb();
    await saveEarlierInvoices(db, 2026, [
      { seq: 1, issueDate: '', subtotalCents: 10000 },
      { seq: 2, issueDate: '', subtotalCents: 20000 },
    ], 1300);

    // The tax rate in Settings changed afterwards; only invoice 2's amount is edited.
    const saved = await saveEarlierInvoices(db, 2026, [
      { seq: 1, issueDate: '2026-01-09', subtotalCents: 10000 },
      { seq: 2, issueDate: '', subtotalCents: 30000 },
    ], 1500);

    expect(saved.map(({ seq, issueDate, taxRateBp, taxCents, totalCents }) => (
      { seq, issueDate, taxRateBp, taxCents, totalCents }
    ))).toEqual([
      { seq: 1, issueDate: '2026-01-09', taxRateBp: 1300, taxCents: 1300, totalCents: 11300 },
      { seq: 2, issueDate: '', taxRateBp: 1500, taxCents: 4500, totalCents: 34500 },
    ]);
  });

  test('refuses a number at or above the first in-app invoice and changes nothing', async () => {
    const db = await freshDb();
    await invoiceNumbered(db, 10);
    await saveEarlierInvoices(db, 2026, [{ seq: 1, issueDate: '', subtotalCents: 1000 }], 1300);
    const before = await listEarlierInvoices(db);

    await expect(saveEarlierInvoices(db, 2026, [
      { seq: 1, issueDate: '', subtotalCents: 1000 },
      { seq: 10, issueDate: '', subtotalCents: 1000 },
    ], 1300)).rejects.toThrow('Invoice #10 is not before #10, the first 2026 invoice made in this app.');

    expect(await listEarlierInvoices(db)).toEqual(before);
  });

  test('rolls back when an in-app invoice takes a number between the check and the save', async () => {
    const db = await freshDb();
    await invoiceNumbered(db, 10);
    await saveEarlierInvoices(db, 2026, [{ seq: 1, issueDate: '', subtotalCents: 1000 }], 1300);
    const before = await listEarlierInvoices(db);
    let raced = false;
    const racing: Db = {
      supportsSqlTransactions: true,
      execute: (sql, params) => db.execute(sql, params),
      select: async <T = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<T[]> => {
        const rows = await db.select<T>(sql, params);
        // After the number check has read the first in-app number, an invoice is locked as #3.
        if (!raced && sql.includes('SELECT MIN(seq) AS min_seq')) {
          raced = true;
          await invoiceNumbered(db, 3);
        }
        return rows;
      },
    };

    await expect(saveEarlierInvoices(racing, 2026, [
      { seq: 1, issueDate: '', subtotalCents: 1000 },
      { seq: 5, issueDate: '', subtotalCents: 5000 },
    ], 1300)).rejects.toThrow(/An invoice made in this app now uses one of these 2026 numbers/);

    expect(raced).toBe(true);
    expect(await listEarlierInvoices(db)).toEqual(before);
  });

  test('refuses a bad year, date, or amount', async () => {
    const db = await freshDb();
    await expect(saveEarlierInvoices(db, 26, [], 1300)).rejects.toThrow(/four-digit year/);
    await expect(saveEarlierInvoices(db, 2026, [
      { seq: 1, issueDate: '2025-12-31', subtotalCents: 100 },
    ], 1300)).rejects.toThrow('The date for invoice #1 must be in 2026.');
    await expect(saveEarlierInvoices(db, 2026, [
      { seq: 1, issueDate: '', subtotalCents: -5 },
    ], 1300)).rejects.toThrow('Enter an amount for invoice #1.');
  });
});

describe('the first in-app invoice number', () => {
  test('is null until an invoice is issued in that year', async () => {
    const db = await freshDb();
    expect(await firstTrackedSeq(db, 2026)).toBeNull();
    await draft(db, null);
    expect(await firstTrackedSeq(db, 2026)).toBeNull();
  });

  test('counts locked and cancelled invoices, per year, but not drafts', async () => {
    const db = await freshDb();
    await invoiceNumbered(db, 12);
    await draft(db, 10);
    expect(await firstTrackedSeq(db, 2026)).toBe(12);
    expect(await firstTrackedSeq(db, 2025)).toBeNull();

    const cancelled = await invoiceNumbered(db, 11);
    await voidInvoice(db, cancelled);
    expect(await firstTrackedSeq(db, 2026)).toBe(11);
  });

  test('a new install\'s blank draft, which suggests #1, leaves room for earlier invoices', async () => {
    const db = await freshDb();
    await draft(db, 1);
    expect(await firstTrackedSeq(db, 2026)).toBeNull();

    const saved = await saveEarlierInvoices(db, 2026, [
      { seq: 1, issueDate: '', subtotalCents: 1000 },
      { seq: 2, issueDate: '', subtotalCents: 2000 },
    ], 1300);
    expect(saved.map((invoice) => invoice.seq)).toEqual([1, 2]);
  });

  test('a draft whose number an earlier invoice then took cannot be locked with it', async () => {
    const db = await freshDb();
    const id = await draft(db, 1);
    await saveEarlierInvoices(db, 2026, [{ seq: 1, issueDate: '', subtotalCents: 1000 }], 1300);

    await expect(finalizeInvoice(db, id))
      .rejects.toThrow(/Invoice number 1 is kept for an earlier invoice/);
    expect(await peekNextSeq(db, 2026, id)).toBe(2);
  });
});

describe('in-app invoice numbers next to earlier invoices', () => {
  test('automatic numbering continues after the earlier invoices', async () => {
    const db = await freshDb();
    await saveEarlierInvoices(db, 2026, [
      { seq: 1, issueDate: '', subtotalCents: 1000 },
      { seq: 9, issueDate: '', subtotalCents: 9000 },
    ], 1300);

    expect(await earlierInvoiceCeiling(db, 2026)).toBe(9);
    expect(await earlierInvoiceCeiling(db, 2025)).toBe(0);
    expect(await takenSeqs(db, 2026)).toEqual([1, 9]);
    expect(await peekNextSeq(db, 2026)).toBe(10);

    const snapshot = await finalizeInvoice(db, await draft(db, null));
    expect(snapshot.invoiceNumber).toBe('10-2026');
  });

  test('an in-app invoice cannot take an earlier number or a gap among them', async () => {
    const db = await freshDb();
    await saveEarlierInvoices(db, 2026, [
      { seq: 1, issueDate: '', subtotalCents: 1000 },
      { seq: 9, issueDate: '', subtotalCents: 9000 },
    ], 1300);
    const header = { year: 2026, issueDate: '2026-06-01', periodStart: '2026-06-01', periodEnd: '2026-06-01' };
    const id = await createDraft(db, header);

    for (const seq of [1, 5, 9]) {
      await expect(saveDraft(db, id, { ...header, seq, lines: [line('R-900', 'VIN00900')] }))
        .rejects.toThrow('Invoice numbers 1 to 9 are kept for earlier invoices this year.');
    }
    await saveDraft(db, id, { ...header, seq: 10, lines: [line('R-900', 'VIN00900')] });
    expect((await finalizeInvoice(db, id)).invoiceNumber).toBe('10-2026');
  });

  test('finalize refuses a number an earlier invoice took after the draft chose it', async () => {
    const db = await freshDb();
    const id = await draft(db, 4);
    // Entered directly, as a racing save would: the draft already holds #4.
    await db.execute(
      `INSERT INTO earlier_invoices (year, seq, subtotal_cents, tax_rate_bp, tax_cents, total_cents)
       VALUES (2026, 6, 1000, 1300, 130, 1130)`,
    );

    await expect(finalizeInvoice(db, id))
      .rejects.toThrow('Invoice numbers 1 to 6 are kept for earlier invoices this year.');
    expect(await db.select('SELECT status FROM invoices WHERE id = ?', [id])).toEqual([{ status: 'draft' }]);
  });
});

describe('bringing saved tax up to date', () => {
  test('retaxAll recalculates every entry at the current rate, changed or not', async () => {
    const db = await freshDb();
    // Entered while Settings said tax was not charged.
    await saveEarlierInvoices(db, 2026, [
      { seq: 1, issueDate: '', subtotalCents: 10000 },
      { seq: 2, issueDate: '', subtotalCents: 20000 },
    ], 0);

    const saved = await saveEarlierInvoices(db, 2026, [
      { seq: 1, issueDate: '', subtotalCents: 10000 },
      { seq: 2, issueDate: '', subtotalCents: 20000 },
    ], 1300, { retaxAll: true });

    expect(saved.map(({ seq, taxRateBp, taxCents, totalCents }) => ({ seq, taxRateBp, taxCents, totalCents }))).toEqual([
      { seq: 1, taxRateBp: 1300, taxCents: 1300, totalCents: 11300 },
      { seq: 2, taxRateBp: 1300, taxCents: 2600, totalCents: 22600 },
    ]);
  });
});
