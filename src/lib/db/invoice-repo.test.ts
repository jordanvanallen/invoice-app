import { test, expect, describe } from 'vitest';
import { createSqlJsDb } from './sqljs-adapter';
import { runMigrations } from './migrate';
import { addEntry, deleteEntryIfUnused, listEntries, renameEntry, setActive } from './catalog-repo';
import { createDraft, getOrCreateLatestDraft, loadDraft, saveDraft, saveDraftInDateOrder, finalizeInvoice, reprintSnapshot, listYears, listFinalizedInvoices, listInvoicesForYear, yearRollup, latestDraftId, listDrafts, deleteDraft, duplicateInvoice, yearClientBreakdown, rangeRollup, rangeClientBreakdown, peekNextSeq, voidInvoice, listVoided, unvoidInvoice, searchInvoices, loadBilledHistory, getInvoiceStatus, deleteVoidedInvoice } from './invoice-repo';
import { allocateSeq } from './numbering-repo';
import { getSettings, saveSettings } from './settings-repo';
import type { LineItem } from '../types';
import { executeStatementsAtomically, type Db, type DbResult } from './db';

async function freshDb() {
  const db = await createSqlJsDb();
  await runMigrations(db);
  return db;
}

function withoutSqlTransactions(db: Db): Db {
  return {
    async execute(sql: string, params: unknown[] = []): Promise<DbResult> {
      if (/^\s*(BEGIN|COMMIT|ROLLBACK)\b/i.test(sql)) {
        throw new Error(`raw transaction command is not supported: ${sql}`);
      }
      return db.execute(sql, params);
    },
    select: db.select.bind(db),
    executeTransaction: (statements) => executeStatementsAtomically(db, statements),
  };
}

function line(over: Partial<LineItem> = {}): LineItem {
  return {
    type: 'completed', position: 0, inspectionNumber: '12345678', clientId: null,
    clientName: 'Acme Lease Corp', locationId: null, location: 'Maplewood',
    date: '2026-05-21', vin8: 'XY12AB99', mileageCents: 0,
    mileageApproverId: null, mileageApproverName: '', mileageApprovalDate: '',
    feeCents: 3800, ...over,
  };
}

/**
 * Distinct completed-row identifiers for an unrelated fixture invoice. Each call site
 * passes its own distinct label (its issue date), so intentional collisions stay explicit.
 */
function unrelatedIds(label: string): Pick<LineItem, 'inspectionNumber' | 'vin8'> {
  return { inspectionNumber: `INS-${label}`, vin8: label.replace(/[^0-9A-Za-z]/g, '').slice(-8).toUpperCase() };
}

describe('invoice draft repo', () => {
  test('create then load returns an empty draft with the given header', async () => {
    const db = await freshDb();
    const id = await createDraft(db, { year: 2026, issueDate: '2026-05-28', periodStart: '2026-05-21', periodEnd: '2026-05-27' });
    const draft = await loadDraft(db, id);
    expect(draft.year).toBe(2026);
    expect(draft.periodStart).toBe('2026-05-21');
    expect(draft.lines).toEqual([]);
  });

  test('saveDraft replaces lines; load returns them ordered by position', async () => {
    const db = await freshDb();
    const id = await createDraft(db, { year: 2026, issueDate: '2026-05-28', periodStart: '2026-05-21', periodEnd: '2026-05-27' });
    await saveDraft(db, id, {
      year: 2026, issueDate: '2026-05-28', periodStart: '2026-05-21', periodEnd: '2026-05-27',
      lines: [line({ position: 1, inspectionNumber: 'B' }), line({ position: 0, inspectionNumber: 'A' })],
    });
    const draft = await loadDraft(db, id);
    expect(draft.lines.map((l) => l.inspectionNumber)).toEqual(['A', 'B']);
    expect(draft.lines).toEqual(expect.arrayContaining([
      expect.objectContaining({
        mileageApproverId: null,
        mileageApproverName: '',
        mileageApprovalDate: '',
      }),
    ]));
  });

  test('saveDraft works on adapters that do not support raw transaction commands', async () => {
    const base = await freshDb();
    const db = withoutSqlTransactions(base);
    const id = await createDraft(db, { year: 2026, issueDate: '2026-05-28', periodStart: '2026-05-21', periodEnd: '2026-05-27' });

    await saveDraft(db, id, {
      seq: 1,
      year: 2026,
      issueDate: '2026-05-28',
      periodStart: '2026-05-21',
      periodEnd: '2026-05-27',
      lines: [line()],
    });

    expect((await loadDraft(db, id)).lines).toHaveLength(1);
  });

  test('an omitted sequence preserves the last valid number while saving all other draft edits', async () => {
    const db = await freshDb();
    const id = await createDraft(db, {
      year: 2026, issueDate: '2026-05-28',
      periodStart: '2026-05-21', periodEnd: '2026-05-27',
    });
    await saveDraft(db, id, {
      seq: 11,
      year: 2026, issueDate: '2026-05-28',
      periodStart: '2026-05-21', periodEnd: '2026-05-27',
      lines: [line({ inspectionNumber: 'DATA-BEFORE' })],
    });

    await saveDraft(db, id, {
      year: 2026, issueDate: '2026-05-29',
      periodStart: '2026-05-22', periodEnd: '2026-05-28',
      lines: [line({ inspectionNumber: 'DATA-SURVIVES' })],
    });

    expect(await loadDraft(db, id)).toEqual(expect.objectContaining({
      seq: 11,
      issueDate: '2026-05-29',
      periodStart: '2026-05-22',
      periodEnd: '2026-05-28',
      lines: [expect.objectContaining({ inspectionNumber: 'DATA-SURVIVES' })],
    }));
  });

  test('an omitted sequence clears an old-year number when the invoice moves into a conflicting year', async () => {
    const db = await freshDb();
    const occupied = await createDraft(db, {
      year: 2027, issueDate: '2027-01-07',
      periodStart: '2027-01-01', periodEnd: '2027-01-06',
    });
    await saveDraft(db, occupied, {
      seq: 11,
      year: 2027, issueDate: '2027-01-07',
      periodStart: '2027-01-01', periodEnd: '2027-01-06',
      lines: [line({ inspectionNumber: 'OCCUPIED', date: '2027-01-06' })],
    });
    await finalizeInvoice(db, occupied);

    const moving = await createDraft(db, {
      year: 2026, issueDate: '2026-12-31',
      periodStart: '2026-12-25', periodEnd: '2026-12-30',
    });
    await saveDraft(db, moving, {
      seq: 11,
      year: 2026, issueDate: '2026-12-31',
      periodStart: '2026-12-25', periodEnd: '2026-12-30',
      lines: [line({ inspectionNumber: 'BEFORE-MOVE' })],
    });

    await saveDraft(db, moving, {
      year: 2027, issueDate: '2027-01-08',
      periodStart: '2027-01-01', periodEnd: '2027-01-07',
      lines: [line({ inspectionNumber: 'SURVIVES-MOVE', date: '2027-01-07' })],
    });

    expect(await loadDraft(db, moving)).toEqual(expect.objectContaining({
      seq: null,
      year: 2027,
      issueDate: '2027-01-08',
      lines: [expect.objectContaining({ inspectionNumber: 'SURVIVES-MOVE' })],
    }));
  });

  test.each(['finalized', 'void'] as const)(
    'rejects an adapter-path save against a %s invoice without changing header or lines',
    async (status) => {
      const db = await freshDb();
      const id = await createDraft(db, {
        year: 2026, issueDate: '2026-05-28',
        periodStart: '2026-05-21', periodEnd: '2026-05-27',
      });
      await saveDraft(db, id, {
        year: 2026, issueDate: '2026-05-28',
        periodStart: '2026-05-21', periodEnd: '2026-05-27',
        lines: [line()],
      });
      await finalizeInvoice(db, id);
      if (status === 'void') await voidInvoice(db, id);
      const invoiceBefore = await db.select('SELECT * FROM invoices WHERE id = ?', [id]);
      const linesBefore = await db.select(
        'SELECT * FROM line_items WHERE invoice_id = ? ORDER BY position, id',
        [id],
      );
      let batches = 0;
      const adapterDb: Db = {
        execute: async (sql, params) => {
          if (/^\s*(BEGIN|COMMIT|ROLLBACK)\b/i.test(sql)) {
            throw new Error(`raw transaction command is not supported: ${sql}`);
          }
          return db.execute(sql, params);
        },
        select: db.select.bind(db),
        executeTransaction: async (statements) => {
          batches += 1;
          return executeStatementsAtomically(db, statements);
        },
      };

      await expect(saveDraft(adapterDb, id, {
        year: 2030, issueDate: '2030-01-10',
        periodStart: '2030-01-01', periodEnd: '2030-01-09',
        lines: [line({ inspectionNumber: '87654321', vin8: 'NEWVIN88' })],
      })).rejects.toThrow(/expected 1 row.*affected 0/i);

      expect(batches).toBe(1);
      expect(await db.select('SELECT * FROM invoices WHERE id = ?', [id])).toEqual(invoiceBefore);
      expect(await db.select(
        'SELECT * FROM line_items WHERE invoice_id = ? ORDER BY position, id',
        [id],
      )).toEqual(linesBefore);
    },
  );

  test('saveDraftInDateOrder persists separate chronological sections and canonical positions', async () => {
    const db = await freshDb();
    const id = await createDraft(db, {
      year: 2026,
      issueDate: '2026-07-14',
      periodStart: '2026-07-01',
      periodEnd: '2026-07-14',
    });

    await saveDraftInDateOrder(db, id, {
      seq: null,
      year: 2026,
      issueDate: '2026-07-14',
      periodStart: '2026-07-01',
      periodEnd: '2026-07-14',
      lines: [
        line({ inspectionNumber: 'completed-new', date: '2026-07-14', position: 8 }),
        line({ type: 'noshow', inspectionNumber: 'noshow-new', date: '2026-07-13', position: 3 }),
        line({ inspectionNumber: 'completed-old', date: '2026-07-01', position: 6 }),
        line({ type: 'noshow', inspectionNumber: 'noshow-old', date: '2026-07-02', position: 2 }),
      ],
    });

    const saved = await loadDraft(db, id);
    expect(saved.lines.map((row) => row.inspectionNumber)).toEqual([
      'completed-old', 'completed-new', 'noshow-old', 'noshow-new',
    ]);
    expect(saved.lines.map((row) => row.position)).toEqual([0, 1, 2, 3]);
  });

  test('a linked client name resolves LIVE — renaming the client updates an open draft', async () => {
    const db = await freshDb();
    const clientId = await addEntry(db, 'clients', 'Globex Finance Grp');
    const id = await createDraft(db, { year: 2026, issueDate: '2026-05-28', periodStart: '2026-05-21', periodEnd: '2026-05-27' });
    await saveDraft(db, id, {
      year: 2026, issueDate: '2026-05-28', periodStart: '2026-05-21', periodEnd: '2026-05-27',
      lines: [line({ clientId, clientName: 'stale text' })],
    });
    await db.execute('UPDATE clients SET name = ? WHERE id = ?', ['Globex Finance Group', clientId]);
    const draft = await loadDraft(db, id);
    expect(draft.lines[0].clientName).toBe('Globex Finance Group');
  });

  test('round-trips a linked approval and resolves an approver rename in a draft', async () => {
    const db = await freshDb();
    const approverId = await addEntry(db, 'approvers', 'Jordan Lee');
    const id = await createDraft(db, {
      year: 2026, issueDate: '2026-07-20',
      periodStart: '2026-07-13', periodEnd: '2026-07-19',
    });
    await saveDraft(db, id, {
      year: 2026, issueDate: '2026-07-20',
      periodStart: '2026-07-13', periodEnd: '2026-07-19',
      lines: [line({
        mileageCents: 1800, mileageApproverId: approverId,
        mileageApproverName: 'Jordan Lee', mileageApprovalDate: '2026-07-18',
      })],
    });
    await renameEntry(db, 'approvers', approverId, 'Jordan A. Lee');
    expect((await loadDraft(db, id)).lines[0]).toMatchObject({
      mileageApproverId: approverId,
      mileageApproverName: 'Jordan A. Lee',
      mileageApprovalDate: '2026-07-18',
    });
  });
});

describe('finalize + reprint', () => {
  test.each(['', '2026-02-30'])(
    'refuses to finalize a draft with invalid issue date %s',
    async (issueDate) => {
      const db = await freshDb();
      const id = await createDraft(db, {
        year: 2026, issueDate, periodStart: '2026-02-01', periodEnd: '2026-02-28',
      });
      await saveDraft(db, id, {
        year: 2026, issueDate, periodStart: '2026-02-01', periodEnd: '2026-02-28',
        lines: [line()],
      });

      await expect(finalizeInvoice(db, id)).rejects.toThrow('Choose a valid invoice date.');
      expect(await getInvoiceStatus(db, id)).toBe('draft');
    },
  );

  test('assigns number, stores snapshot + totals, sets status', async () => {
    const db = await freshDb();
    const clientId = await addEntry(db, 'clients', 'Acme Lease Corp');
    const id = await createDraft(db, { year: 2026, issueDate: '2026-05-28', periodStart: '2026-05-21', periodEnd: '2026-05-27' });
    await saveDraft(db, id, {
      year: 2026, issueDate: '2026-05-28', periodStart: '2026-05-21', periodEnd: '2026-05-27',
      lines: [line({ clientId, clientName: 'Acme Lease Corp' })],
    });
    const snap = await finalizeInvoice(db, id);
    expect(snap.invoiceNumber).toBe('1-2026');
    expect(snap.totals.subtotalCents).toBe(3800);
    expect(snap.totals.taxCents).toBe(494);
    const [row] = await db.select<{ status: string; seq: number; total_cents: number }>(
      'SELECT status, seq, total_cents FROM invoices WHERE id = ?', [id]);
    expect(row.status).toBe('finalized');
    expect(row.seq).toBe(1);
    expect(row.total_cents).toBe(4294);
  });

  test('retries automatic allocation when another automatic finalization wins the first number', async () => {
    const db = await freshDb();
    const firstId = await createDraft(db, {
      year: 2026, issueDate: '2026-07-20',
      periodStart: '2026-07-13', periodEnd: '2026-07-19',
    });
    const secondId = await createDraft(db, {
      year: 2026, issueDate: '2026-07-21',
      periodStart: '2026-07-14', periodEnd: '2026-07-20',
    });
    await saveDraft(db, firstId, {
      year: 2026, issueDate: '2026-07-20',
      periodStart: '2026-07-13', periodEnd: '2026-07-19',
      lines: [line({ inspectionNumber: '10000001', vin8: 'FIRST001' })],
    });
    await saveDraft(db, secondId, {
      year: 2026, issueDate: '2026-07-21',
      periodStart: '2026-07-14', periodEnd: '2026-07-20',
      lines: [line({ inspectionNumber: '10000002', vin8: 'SECOND02' })],
    });
    let competingFinalized = false;
    const racingDb: Db = {
      execute: (sql, params) => db.execute(sql, params),
      select: db.select.bind(db),
      executeTransaction: async (statements) => {
        if (!competingFinalized && statements.some((statement) => statement.sql.includes("status = 'finalized'"))) {
          competingFinalized = true;
          await finalizeInvoice(db, secondId);
        }
        return executeStatementsAtomically(db, statements);
      },
    };

    const firstSnapshot = await finalizeInvoice(racingDb, firstId);
    const competingSnapshot = await reprintSnapshot(db, secondId);

    expect(competingFinalized).toBe(true);
    expect(competingSnapshot.invoiceNumber).toBe('1-2026');
    expect(firstSnapshot.invoiceNumber).toBe('2-2026');
    expect(await reprintSnapshot(db, firstId)).toEqual(firstSnapshot);
    expect(await reprintSnapshot(db, secondId)).toEqual(competingSnapshot);
    expect(await db.select(
      'SELECT id, seq, status FROM invoices WHERE id IN (?, ?) ORDER BY seq',
      [firstId, secondId],
    )).toEqual([
      { id: secondId, seq: 1, status: 'finalized' },
      { id: firstId, seq: 2, status: 'finalized' },
    ]);
    expect(await db.select('SELECT year, last_seq FROM year_counters'))
      .toEqual([{ year: 2026, last_seq: 2 }]);
  });

  test('retries automatic allocation above a concurrently finalized higher manual number', async () => {
    const db = await freshDb();
    const automaticId = await createDraft(db, {
      year: 2026, issueDate: '2026-07-20',
      periodStart: '2026-07-13', periodEnd: '2026-07-19',
    });
    const manualId = await createDraft(db, {
      year: 2026, issueDate: '2026-07-21',
      periodStart: '2026-07-14', periodEnd: '2026-07-20',
    });
    const automaticDraft = {
      year: 2026, issueDate: '2026-07-20',
      periodStart: '2026-07-13', periodEnd: '2026-07-19',
      lines: [line({ inspectionNumber: '20000001', vin8: 'AUTOM001' })],
    };
    const manualDraft = {
      year: 2026, issueDate: '2026-07-21',
      periodStart: '2026-07-14', periodEnd: '2026-07-20',
      lines: [line({ inspectionNumber: '20000002', vin8: 'MANUAL02' })],
    };
    await saveDraft(db, automaticId, automaticDraft);
    await saveDraft(db, manualId, manualDraft);
    let manualFinalized = false;
    const racingDb: Db = {
      execute: (sql, params) => db.execute(sql, params),
      select: db.select.bind(db),
      executeTransaction: async (statements) => {
        if (!manualFinalized && statements.some((statement) => statement.sql.includes("status = 'finalized'"))) {
          manualFinalized = true;
          await saveDraft(db, manualId, { ...manualDraft, seq: 9 });
          await finalizeInvoice(db, manualId);
        }
        return executeStatementsAtomically(db, statements);
      },
    };

    const automaticSnapshot = await finalizeInvoice(racingDb, automaticId);
    const manualSnapshot = await reprintSnapshot(db, manualId);

    expect(manualFinalized).toBe(true);
    expect(manualSnapshot.invoiceNumber).toBe('9-2026');
    expect(automaticSnapshot.invoiceNumber).toBe('10-2026');
    expect(await reprintSnapshot(db, automaticId)).toEqual(automaticSnapshot);
    expect(await reprintSnapshot(db, manualId)).toEqual(manualSnapshot);
    expect(await db.select(
      'SELECT id, seq, status FROM invoices WHERE id IN (?, ?) ORDER BY seq',
      [automaticId, manualId],
    )).toEqual([
      { id: manualId, seq: 9, status: 'finalized' },
      { id: automaticId, seq: 10, status: 'finalized' },
    ]);
    expect(await db.select('SELECT year, last_seq FROM year_counters'))
      .toEqual([{ year: 2026, last_seq: 10 }]);
  });

  test.each([
    { sequenceKind: 'automatic', seq: null },
    { sequenceKind: 'manual', seq: 9 },
  ])('rejects an invalid approval before $sequenceKind sequence mutation', async ({ seq }) => {
    const db = await freshDb();
    const id = await createDraft(db, {
      year: 2026, issueDate: '2026-07-20',
      periodStart: '2026-07-13', periodEnd: '2026-07-19',
    });
    await saveDraft(db, id, {
      seq,
      year: 2026, issueDate: '2026-07-20',
      periodStart: '2026-07-13', periodEnd: '2026-07-19',
      lines: [line({
        mileageCents: 1800,
        mileageApproverId: null,
        mileageApproverName: 'Jordan Lee',
        mileageApprovalDate: '2026-07-18',
      })],
    });

    await expect(finalizeInvoice(db, id)).rejects.toThrow(/saved approver/i);
    expect(await db.select('SELECT * FROM year_counters')).toEqual([]);
    expect(await db.select(
      'SELECT status, finalized_at, subtotal_cents, tax_cents, total_cents, snapshot_json FROM invoices WHERE id = ?',
      [id],
    )).toEqual([{
      status: 'draft', finalized_at: null, subtotal_cents: 0,
      tax_cents: 0, total_cents: 0, snapshot_json: null,
    }]);
  });

  test('retries a competing sequence write and leaves no partial first attempt', async () => {
    const db = await freshDb();
    const id = await createDraft(db, {
      year: 2026, issueDate: '2026-07-20',
      periodStart: '2026-07-13', periodEnd: '2026-07-19',
    });
    await saveDraft(db, id, {
      year: 2026, issueDate: '2026-07-20',
      periodStart: '2026-07-13', periodEnd: '2026-07-19',
      lines: [line()],
    });
    let raceInjected = false;
    const failingDb: Db = {
      supportsSqlTransactions: true,
      select: async <T = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<T[]> => {
        const rows = await db.select<T>(sql, params);
        if (!raceInjected && sql.includes('(SELECT MAX(seq) FROM invoices')) {
          raceInjected = true;
          await db.execute(
            `INSERT INTO invoices
               (year, seq, status, issue_date, period_start, period_end)
             VALUES (2026, 1, 'finalized', '2026-07-20', '2026-07-13', '2026-07-19')`,
          );
        }
        return rows;
      },
      execute: (sql, params) => db.execute(sql, params),
    };

    const snapshot = await finalizeInvoice(failingDb, id);

    expect(raceInjected).toBe(true);
    expect(snapshot.invoiceNumber).toBe('2-2026');
    expect(await reprintSnapshot(db, id)).toEqual(snapshot);
    expect(await db.select('SELECT * FROM year_counters'))
      .toEqual([{ year: 2026, last_seq: 2 }]);
    expect(await db.select(
      'SELECT seq, status, finalized_at, subtotal_cents, tax_cents, total_cents, snapshot_json FROM invoices WHERE id = ?',
      [id],
    )).toEqual([{
      seq: 2, status: 'finalized', finalized_at: '2026-07-20', subtotal_cents: 3800,
      tax_cents: 494, total_cents: 4294, snapshot_json: JSON.stringify(snapshot),
    }]);
  });

  test('does not retry an arbitrary finalization SQL error and rolls back the entire batch', async () => {
    const db = await freshDb();
    const id = await createDraft(db, {
      year: 2026, issueDate: '2026-07-20',
      periodStart: '2026-07-13', periodEnd: '2026-07-19',
    });
    await saveDraft(db, id, {
      year: 2026, issueDate: '2026-07-20',
      periodStart: '2026-07-13', periodEnd: '2026-07-19',
      lines: [line()],
    });
    await db.execute(`CREATE TRIGGER fail_invoice_finalize
      BEFORE UPDATE ON invoices
      WHEN NEW.status = 'finalized'
      BEGIN
        SELECT RAISE(FAIL, 'injected finalization failure');
      END`);
    let batches = 0;
    const failingDb: Db = {
      execute: (sql, params) => db.execute(sql, params),
      select: db.select.bind(db),
      executeTransaction: async (statements) => {
        batches += 1;
        return executeStatementsAtomically(db, statements);
      },
    };

    await expect(finalizeInvoice(failingDb, id)).rejects.toThrow(/injected finalization failure/i);

    expect(batches).toBe(1);
    expect(await db.select('SELECT * FROM year_counters')).toEqual([]);
    expect(await db.select(
      'SELECT status, finalized_at, subtotal_cents, tax_cents, total_cents, snapshot_json FROM invoices WHERE id = ?',
      [id],
    )).toEqual([{
      status: 'draft', finalized_at: null, subtotal_cents: 0,
      tax_cents: 0, total_cents: 0, snapshot_json: null,
    }]);
  });

  test('bounds repeated automatic reservation conflicts without persisting partial state', async () => {
    const db = await freshDb();
    const id = await createDraft(db, {
      year: 2026, issueDate: '2026-07-20',
      periodStart: '2026-07-13', periodEnd: '2026-07-19',
    });
    await saveDraft(db, id, {
      year: 2026, issueDate: '2026-07-20',
      periodStart: '2026-07-13', periodEnd: '2026-07-19',
      lines: [line()],
    });
    let attempts = 0;
    const conflictingDb: Db = {
      execute: (sql, params) => db.execute(sql, params),
      select: db.select.bind(db),
      executeTransaction: async () => {
        attempts += 1;
        throw new Error('Expected 1 row(s) affected; affected 0.');
      },
    };

    await expect(finalizeInvoice(conflictingDb, id)).rejects.toThrow(
      /expected 1 row.*affected 0/i,
    );

    expect(attempts).toBe(3);
    expect(await db.select('SELECT * FROM year_counters')).toEqual([]);
    expect(await db.select(
      'SELECT status, finalized_at, snapshot_json FROM invoices WHERE id = ?', [id],
    )).toEqual([{ status: 'draft', finalized_at: null, snapshot_json: null }]);
  });

  test('rejects a stale finalization when a concurrent save advances the draft revision', async () => {
    const db = await freshDb();
    const id = await createDraft(db, {
      year: 2026, issueDate: '2026-07-20',
      periodStart: '2026-07-13', periodEnd: '2026-07-19',
    });
    await saveDraft(db, id, {
      year: 2026, issueDate: '2026-07-20',
      periodStart: '2026-07-13', periodEnd: '2026-07-19',
      lines: [line({ inspectionNumber: '11111111', vin8: 'OLDVIN11' })],
    });
    const latestDraft = {
      year: 2026, issueDate: '2026-07-21',
      periodStart: '2026-07-14', periodEnd: '2026-07-20',
      lines: [line({
        inspectionNumber: '22222222', vin8: 'NEWVIN22',
        date: '2026-07-20', feeCents: 4100,
      })],
    };
    let saveInjected = false;
    const racingDb: Db = {
      execute: (sql, params) => db.execute(sql, params),
      select: db.select.bind(db),
      executeTransaction: async (statements) => {
        if (!saveInjected && statements.some((statement) => statement.sql.includes("status = 'finalized'"))) {
          saveInjected = true;
          await saveDraft(db, id, latestDraft);
        }
        return executeStatementsAtomically(db, statements);
      },
    };

    await expect(finalizeInvoice(racingDb, id)).rejects.toThrow(/expected 1 row.*affected 0/i);

    expect(saveInjected).toBe(true);
    expect(await loadDraft(db, id)).toEqual({ seq: null, ...latestDraft });
    expect(await db.select('SELECT draft_revision FROM invoices WHERE id = ?', [id]))
      .toEqual([{ draft_revision: 2 }]);
    expect(await db.select('SELECT * FROM year_counters')).toEqual([]);
    expect(await db.select(
      'SELECT status, finalized_at, subtotal_cents, tax_cents, total_cents, snapshot_json FROM invoices WHERE id = ?',
      [id],
    )).toEqual([{
      status: 'draft', finalized_at: null, subtotal_cents: 0,
      tax_cents: 0, total_cents: 0, snapshot_json: null,
    }]);
  });

  test('rejects a stale finalization when approver deletion invalidates its loaded draft', async () => {
    const db = await freshDb();
    const approverId = await addEntry(db, 'approvers', 'Jordan Lee');
    const id = await createDraft(db, {
      year: 2026, issueDate: '2026-07-20',
      periodStart: '2026-07-13', periodEnd: '2026-07-19',
    });
    await saveDraft(db, id, {
      year: 2026, issueDate: '2026-07-20',
      periodStart: '2026-07-13', periodEnd: '2026-07-19',
      lines: [line({
        mileageCents: 1800,
        mileageApproverId: approverId,
        mileageApproverName: 'Jordan Lee',
        mileageApprovalDate: '2026-07-18',
      })],
    });
    let deletionInjected = false;
    const racingDb: Db = {
      execute: (sql, params) => db.execute(sql, params),
      select: db.select.bind(db),
      executeTransaction: async (statements) => {
        if (!deletionInjected && statements.some((statement) => statement.sql.includes("status = 'finalized'"))) {
          deletionInjected = true;
          expect(await deleteEntryIfUnused(db, 'approvers', approverId)).toBe(true);
        }
        return executeStatementsAtomically(db, statements);
      },
    };

    await expect(finalizeInvoice(racingDb, id)).rejects.toThrow(/expected 1 row.*affected 0/i);

    expect(deletionInjected).toBe(true);
    expect(await listEntries(db, 'approvers')).toEqual([]);
    expect(await db.select(
      `SELECT mileage_approver_id, mileage_approver_name
         FROM line_items WHERE invoice_id = ?`,
      [id],
    )).toEqual([{
      mileage_approver_id: null,
      mileage_approver_name: 'Jordan Lee',
    }]);
    expect(await db.select('SELECT draft_revision FROM invoices WHERE id = ?', [id]))
      .toEqual([{ draft_revision: 2 }]);
    expect(await db.select('SELECT * FROM year_counters')).toEqual([]);
    expect(await db.select(
      'SELECT status, finalized_at, subtotal_cents, tax_cents, total_cents, snapshot_json FROM invoices WHERE id = ?',
      [id],
    )).toEqual([{
      status: 'draft', finalized_at: null, subtotal_cents: 0,
      tax_cents: 0, total_cents: 0, snapshot_json: null,
    }]);
  });

  test('finalize stores a date/inspection-number ordered snapshot that reprints identically', async () => {
    const db = await freshDb();
    const id = await createDraft(db, {
      year: 2026,
      issueDate: '2026-07-14',
      periodStart: '2026-07-01',
      periodEnd: '2026-07-14',
    });
    await saveDraft(db, id, {
      seq: null,
      year: 2026,
      issueDate: '2026-07-14',
      periodStart: '2026-07-01',
      periodEnd: '2026-07-14',
      lines: [
        line({ inspectionNumber: 'completed-10', vin8: 'ORDER010', date: '2026-07-14', position: 0 }),
        line({ type: 'noshow', inspectionNumber: 'noshow-new', date: '2026-07-13', position: 1 }),
        line({ inspectionNumber: 'completed-old', vin8: 'ORDEROLD', date: '2026-07-01', position: 2 }),
        line({ type: 'noshow', inspectionNumber: 'noshow-old', date: '2026-07-02', position: 3 }),
        line({ inspectionNumber: 'completed-2', vin8: 'ORDER002', date: '2026-07-14', position: 4 }),
      ],
    });

    const finalized = await finalizeInvoice(db, id);
    const reprinted = await reprintSnapshot(db, id);

    expect(finalized.lines.map((row) => row.inspectionNumber)).toEqual([
      'completed-old', 'completed-2', 'completed-10', 'noshow-old', 'noshow-new',
    ]);
    expect(reprinted.lines).toEqual(finalized.lines);
  });

  test('finalizeInvoice works on adapters that do not support raw transaction commands', async () => {
    const base = await freshDb();
    const db = withoutSqlTransactions(base);
    const id = await createDraft(db, { year: 2026, issueDate: '2026-05-28', periodStart: '2026-05-21', periodEnd: '2026-05-27' });
    await saveDraft(db, id, {
      year: 2026, issueDate: '2026-05-28', periodStart: '2026-05-21', periodEnd: '2026-05-27',
      lines: [line()],
    });

    const snap = await finalizeInvoice(db, id);

    expect(snap.invoiceNumber).toBe('1-2026');
    expect(await getInvoiceStatus(db, id)).toBe('finalized');
  });

  test('saveDraft preserves a selected invoice sequence on reload', async () => {
    const db = await freshDb();
    const id = await createDraft(db, { year: 2026, issueDate: '2026-06-21', periodStart: '2026-06-15', periodEnd: '2026-06-21' });

    await saveDraft(db, id, {
      seq: 11,
      year: 2026,
      issueDate: '2026-06-21',
      periodStart: '2026-06-15',
      periodEnd: '2026-06-21',
      lines: [line()],
    });

    expect((await loadDraft(db, id)).seq).toBe(11);
  });

  test('finalizes with the selected sequence and advances the next default', async () => {
    const db = await freshDb();
    const id = await createDraft(db, { year: 2026, issueDate: '2026-06-21', periodStart: '2026-06-15', periodEnd: '2026-06-21' });
    await saveDraft(db, id, {
      seq: 11,
      year: 2026,
      issueDate: '2026-06-21',
      periodStart: '2026-06-15',
      periodEnd: '2026-06-21',
      lines: [line()],
    });

    const snap = await finalizeInvoice(db, id);

    expect(snap.invoiceNumber).toBe('11-2026');
    expect(await peekNextSeq(db, 2026)).toBe(12);
  });

  test('finalize derives the invoice year from issueDate when the saved draft year mismatches', async () => {
    const db = await freshDb();
    const id = await createDraft(db, { year: 2026, issueDate: '2026-12-30', periodStart: '2026-12-15', periodEnd: '2026-12-30' });
    await saveDraft(db, id, {
      seq: 11,
      year: 2026,
      issueDate: '2027-01-03',
      periodStart: '2026-12-15',
      periodEnd: '2026-12-30',
      lines: [line()],
    });

    const snap = await finalizeInvoice(db, id);
    const [row] = await db.select<{ year: number; seq: number }>(
      'SELECT year, seq FROM invoices WHERE id = ?',
      [id],
    );

    expect(snap.invoiceNumber).toBe('11-2027');
    expect(snap.year).toBe(2027);
    expect(row.year).toBe(2027);
    expect(row.seq).toBe(11);
    expect(await peekNextSeq(db, 2027)).toBe(12);
  });

  test('rejects saving a selected sequence already used by another invoice in the year', async () => {
    const db = await freshDb();
    const first = await createDraft(db, { year: 2026, issueDate: '2026-06-21', periodStart: '2026-06-15', periodEnd: '2026-06-21' });
    await saveDraft(db, first, {
      seq: 11,
      year: 2026,
      issueDate: '2026-06-21',
      periodStart: '2026-06-15',
      periodEnd: '2026-06-21',
      lines: [line()],
    });
    await finalizeInvoice(db, first);

    const second = await createDraft(db, { year: 2026, issueDate: '2026-06-22', periodStart: '2026-06-15', periodEnd: '2026-06-21' });
    await expect(saveDraft(db, second, {
      seq: 11,
      year: 2026,
      issueDate: '2026-06-22',
      periodStart: '2026-06-15',
      periodEnd: '2026-06-21',
      lines: [line({ inspectionNumber: '22222222', vin8: 'XY12AB98' })],
    })).rejects.toThrow('Invoice number 11 is already used this year.');
  });

  test('peekNextSeq follows the highest stored sequence while ignoring the current draft', async () => {
    const db = await freshDb();
    const id = await createDraft(db, { year: 2026, issueDate: '2026-06-21', periodStart: '2026-06-15', periodEnd: '2026-06-21' });
    await saveDraft(db, id, {
      seq: 11,
      year: 2026,
      issueDate: '2026-06-21',
      periodStart: '2026-06-15',
      periodEnd: '2026-06-21',
      lines: [line()],
    });

    expect(await peekNextSeq(db, 2026)).toBe(12);
    expect(await peekNextSeq(db, 2026, id)).toBe(1);
  });

  test('reprint is value-stable after the client is later renamed', async () => {
    const db = await freshDb();
    const clientId = await addEntry(db, 'clients', 'Globex Finance Grp');
    const id = await createDraft(db, { year: 2026, issueDate: '2026-05-28', periodStart: '2026-05-21', periodEnd: '2026-05-27' });
    await saveDraft(db, id, {
      year: 2026, issueDate: '2026-05-28', periodStart: '2026-05-21', periodEnd: '2026-05-27',
      lines: [line({ clientId, clientName: 'Globex Finance Grp' })],
    });
    await finalizeInvoice(db, id);
    await db.execute('UPDATE clients SET name = ? WHERE id = ?', ['Globex Finance Group', clientId]);
    const s = await getSettings(db);
    await saveSettings(db, { ...s, defaultCompletedFeeCents: 4000 });
    const reprinted = await reprintSnapshot(db, id);
    expect(reprinted.lines[0].clientName).toBe('Globex Finance Grp'); // frozen as issued
    expect(reprinted.totals.totalCents).toBe(4294);
  });

  test('reprint retains the finalized approver after catalog rename and deactivation', async () => {
    const db = await freshDb();
    const approverId = await addEntry(db, 'approvers', 'Jordan Lee');
    const id = await createDraft(db, {
      year: 2026, issueDate: '2026-07-20',
      periodStart: '2026-07-13', periodEnd: '2026-07-19',
    });
    await saveDraft(db, id, {
      year: 2026, issueDate: '2026-07-20',
      periodStart: '2026-07-13', periodEnd: '2026-07-19',
      lines: [line({
        mileageCents: 1800,
        mileageApproverId: approverId,
        mileageApproverName: 'Jordan Lee',
        mileageApprovalDate: '2026-07-18',
      })],
    });

    const finalized = await finalizeInvoice(db, id);
    await renameEntry(db, 'approvers', approverId, 'Jordan A. Lee');
    await setActive(db, 'approvers', approverId, false);
    const reprinted = await reprintSnapshot(db, id);

    expect(finalized.lines[0]).toMatchObject({
      mileageApproverId: approverId,
      mileageApproverName: 'Jordan Lee',
      mileageApprovalDate: '2026-07-18',
    });
    expect(reprinted.lines[0]).toMatchObject({
      mileageApproverId: approverId,
      mileageApproverName: 'Jordan Lee',
      mileageApprovalDate: '2026-07-18',
    });
  });
});

describe('by-year views', () => {
  async function finalizedInvoice(db: Awaited<ReturnType<typeof freshDb>>, issueDate: string) {
    const id = await createDraft(db, { year: Number(issueDate.slice(0, 4)), issueDate, periodStart: issueDate, periodEnd: issueDate });
    await saveDraft(db, id, {
      year: Number(issueDate.slice(0, 4)), issueDate, periodStart: issueDate, periodEnd: issueDate,
      lines: [line(unrelatedIds(issueDate))],
    });
    return finalizeInvoice(db, id);
  }

  test('rollup sums totals for the year and counts invoices', async () => {
    const db = await freshDb();
    await finalizedInvoice(db, '2026-05-28');
    await finalizedInvoice(db, '2026-06-10');
    const r = await yearRollup(db, 2026);
    expect(r.count).toBe(2);
    expect(r.totalBilledCents).toBe(2 * 4294);
    expect(r.totalTaxCents).toBe(2 * 494);
  });

  test('listYears returns distinct issue-date years descending', async () => {
    const db = await freshDb();
    await finalizedInvoice(db, '2026-05-28');
    await finalizedInvoice(db, '2027-01-04');
    expect(await listYears(db)).toEqual([2027, 2026]);
  });

  test('listInvoicesForYear returns finalized invoices for that year', async () => {
    const db = await freshDb();
    const snap = await finalizedInvoice(db, '2026-05-28');
    const list = await listInvoicesForYear(db, 2026);
    expect(list.length).toBe(1);
    expect(list[0].invoiceNumber).toBe(snap.invoiceNumber);
    expect(list[0].totalCents).toBe(4294);
  });

  test('orders active and searched invoice history by number ascending within the year', async () => {
    const db = await freshDb();
    await finalizedInvoice(db, '2026-06-30');
    await finalizedInvoice(db, '2026-05-01');
    await finalizedInvoice(db, '2026-06-01');

    expect((await listInvoicesForYear(db, 2026)).map((invoice) => invoice.invoiceNumber))
      .toEqual(['1-2026', '2-2026', '3-2026']);
    expect((await searchInvoices(db, 'Acme Lease Corp')).map((invoice) => invoice.invoiceNumber))
      .toEqual(['1-2026', '2-2026', '3-2026']);
  });
});

describe('latestDraftId', () => {
  test('concurrent launch initialization creates only one blank draft', async () => {
    const db = await freshDb();
    const header = {
      year: 2026, issueDate: '2026-05-28',
      periodStart: '2026-05-21', periodEnd: '2026-05-27',
    };

    const ids = await Promise.all([
      getOrCreateLatestDraft(db, header),
      getOrCreateLatestDraft(db, header),
    ]);

    expect(ids[0]).toBe(ids[1]);
    expect(await listDrafts(db)).toHaveLength(1);
  });

  test('launch initialization reopens an existing draft without adding another', async () => {
    const db = await freshDb();
    const existing = await createDraft(db, {
      year: 2026, issueDate: '2026-05-28',
      periodStart: '2026-05-21', periodEnd: '2026-05-27',
    });

    const opened = await getOrCreateLatestDraft(db, {
      year: 2027, issueDate: '2027-01-07',
      periodStart: '2027-01-01', periodEnd: '2027-01-07',
    });

    expect(opened).toBe(existing);
    expect(await listDrafts(db)).toHaveLength(1);
  });

  test('returns null when there are no drafts, then the newest draft id', async () => {
    const db = await freshDb();
    expect(await latestDraftId(db)).toBeNull();
    const a = await createDraft(db, { year: 2026, issueDate: '2026-05-28', periodStart: '2026-05-21', periodEnd: '2026-05-27' });
    const b = await createDraft(db, { year: 2026, issueDate: '2026-06-04', periodStart: '2026-05-28', periodEnd: '2026-06-03' });
    expect(await latestDraftId(db)).toBe(b);
    // finalizing the newest leaves the older draft as the latest remaining draft
    await saveDraft(db, b, {
      year: 2026, issueDate: '2026-06-04',
      periodStart: '2026-05-28', periodEnd: '2026-06-03',
      lines: [line()],
    });
    await finalizeInvoice(db, b);
    expect(await latestDraftId(db)).toBe(a);
  });

  test('lists every recoverable draft instead of hiding older saved work', async () => {
    const db = await freshDb();
    const older = await createDraft(db, {
      year: 2026, issueDate: '2026-05-28',
      periodStart: '2026-05-21', periodEnd: '2026-05-27',
    });
    await saveDraft(db, older, {
      seq: 7,
      year: 2026, issueDate: '2026-05-28',
      periodStart: '2026-05-21', periodEnd: '2026-05-27',
      lines: [line({ inspectionNumber: 'RECOVER-ME' })],
    });
    const newer = await createDraft(db, {
      year: 2026, issueDate: '2026-06-04',
      periodStart: '2026-05-28', periodEnd: '2026-06-03',
    });

    expect(await latestDraftId(db)).toBe(newer);
    expect(await listDrafts(db)).toEqual([
      expect.objectContaining({ id: newer, seq: null, lineCount: 0 }),
      expect.objectContaining({ id: older, seq: 7, lineCount: 1, draftRevision: 1 }),
    ]);
  });

  test('deletes only an explicitly selected draft and leaves finalized invoices untouched', async () => {
    const db = await freshDb();
    const draftId = await createDraft(db, {
      year: 2026, issueDate: '2026-05-28',
      periodStart: '2026-05-21', periodEnd: '2026-05-27',
    });
    await saveDraft(db, draftId, {
      year: 2026, issueDate: '2026-05-28',
      periodStart: '2026-05-21', periodEnd: '2026-05-27',
      lines: [line()],
    });
    const finalizedId = await createDraft(db, {
      year: 2026, issueDate: '2026-06-04',
      periodStart: '2026-05-28', periodEnd: '2026-06-03',
    });
    await saveDraft(db, finalizedId, {
      year: 2026, issueDate: '2026-06-04',
      periodStart: '2026-05-28', periodEnd: '2026-06-03',
      lines: [line()],
    });
    await finalizeInvoice(db, finalizedId);

    await deleteDraft(db, draftId);
    expect(await listDrafts(db)).toEqual([]);
    expect(await getInvoiceStatus(db, finalizedId)).toBe('finalized');
    await expect(deleteDraft(db, finalizedId)).rejects.toThrow(/expected 1 row.*affected 0/i);
    expect(await getInvoiceStatus(db, finalizedId)).toBe('finalized');
  });
});

describe('duplicateInvoice', () => {
  test('copies lines into a new draft with fresh dates', async () => {
    const db = await freshDb();
    const clientId = await addEntry(db, 'clients', 'Acme Lease Corp');
    const srcId = await createDraft(db, { year: 2026, issueDate: '2026-05-28', periodStart: '2026-05-21', periodEnd: '2026-05-27' });
    await saveDraft(db, srcId, {
      year: 2026, issueDate: '2026-05-28', periodStart: '2026-05-21', periodEnd: '2026-05-27',
      lines: [line({ clientId, clientName: 'Acme Lease Corp', inspectionNumber: 'X1' })],
    });
    await finalizeInvoice(db, srcId);
    const dupId = await duplicateInvoice(db, srcId, { year: 2026, issueDate: '2026-06-04', periodStart: '2026-05-28', periodEnd: '2026-06-03' });
    expect(dupId).not.toBe(srcId);
    const dup = await loadDraft(db, dupId);
    expect(dup.issueDate).toBe('2026-06-04');
    expect(dup.lines.map((l) => l.inspectionNumber)).toEqual(['X1']);
    const [row] = await db.select<{ status: string }>('SELECT status FROM invoices WHERE id = ?', [dupId]);
    expect(row.status).toBe('draft');
  });

  test('derives the duplicate year from its issue date', async () => {
    const db = await freshDb();
    const sourceId = await createDraft(db, {
      year: 2026, issueDate: '2026-12-31',
      periodStart: '2026-12-20', periodEnd: '2026-12-31',
    });
    await saveDraft(db, sourceId, {
      year: 2026, issueDate: '2026-12-31',
      periodStart: '2026-12-20', periodEnd: '2026-12-31',
      lines: [line()],
    });

    const duplicateId = await duplicateInvoice(db, sourceId, {
      year: 2026, issueDate: '2027-01-03',
      periodStart: '2026-12-27', periodEnd: '2027-01-02',
    });

    expect(await db.select('SELECT year FROM invoices WHERE id = ?', [duplicateId]))
      .toEqual([{ year: 2027 }]);
  });

  test('rolls back a duplicate batch when another invoice claims its explicit id', async () => {
    const db = await freshDb();
    const sourceId = await createDraft(db, {
      year: 2026, issueDate: '2026-07-20',
      periodStart: '2026-07-13', periodEnd: '2026-07-19',
    });
    await saveDraft(db, sourceId, {
      year: 2026, issueDate: '2026-07-20',
      periodStart: '2026-07-13', periodEnd: '2026-07-19',
      lines: [line()],
    });
    const sourceBefore = await loadDraft(db, sourceId);
    const sourceRowsBefore = await db.select(
      'SELECT * FROM line_items WHERE invoice_id = ? ORDER BY position, id',
      [sourceId],
    );
    let claimedId: number | null = null;
    const racingDb: Db = {
      execute: (sql, params) => db.execute(sql, params),
      select: db.select.bind(db),
      executeTransaction: async (statements) => {
        claimedId = Number(statements[0]?.params?.[0]);
        await db.execute(
          `INSERT INTO invoices
             (id, year, status, issue_date, period_start, period_end)
           VALUES (?, 2026, 'draft', '2026-07-27', '2026-07-20', '2026-07-26')`,
          [claimedId],
        );
        return executeStatementsAtomically(db, statements);
      },
    };

    await expect(duplicateInvoice(racingDb, sourceId, {
      year: 2026, issueDate: '2026-07-27',
      periodStart: '2026-07-20', periodEnd: '2026-07-26',
    })).rejects.toThrow();

    expect(claimedId).not.toBeNull();
    expect(await loadDraft(db, sourceId)).toEqual(sourceBefore);
    expect(await db.select(
      'SELECT * FROM line_items WHERE invoice_id = ? ORDER BY position, id',
      [sourceId],
    )).toEqual(sourceRowsBefore);
    expect(await db.select('SELECT id, status FROM invoices WHERE id = ?', [claimedId]))
      .toEqual([{ id: claimedId, status: 'draft' }]);
    expect(await db.select('SELECT * FROM line_items WHERE invoice_id = ?', [claimedId])).toEqual([]);
  });

  test('clears every approval field for each line and source state', async () => {
    for (const sourceStatus of ['draft', 'finalized', 'void'] as const) {
      const db = await freshDb();
      const approverId = await addEntry(db, 'approvers', 'Jordan Lee');
      const sourceId = await createDraft(db, {
        year: 2026, issueDate: '2026-07-20',
        periodStart: '2026-07-13', periodEnd: '2026-07-19',
      });
      const approved = {
        mileageApproverId: approverId,
        mileageApproverName: 'Jordan Lee',
        mileageApprovalDate: '2026-07-18',
      };
      await saveDraft(db, sourceId, {
        year: 2026, issueDate: '2026-07-20',
        periodStart: '2026-07-13', periodEnd: '2026-07-19',
        lines: [
          line({ position: 0, type: 'completed', inspectionNumber: '10000001', vin8: 'VIN00001', mileageCents: 1800, ...approved }),
          line({ position: 1, type: 'completed', inspectionNumber: '10000002', vin8: 'VIN00002', mileageCents: 0, ...approved }),
          line({ position: 2, type: 'noshow', inspectionNumber: '10000003', vin8: 'VIN00003', mileageCents: 1800, ...approved }),
          line({ position: 3, type: 'noshow', inspectionNumber: '10000004', vin8: 'VIN00004', mileageCents: 0, ...approved }),
        ],
      });
      if (sourceStatus !== 'draft') await finalizeInvoice(db, sourceId);
      if (sourceStatus === 'void') await voidInvoice(db, sourceId);
      expect((await loadDraft(db, sourceId)).lines.map((row) => ({
        id: row.mileageApproverId,
        name: row.mileageApproverName,
        date: row.mileageApprovalDate,
      })), sourceStatus).toEqual(Array.from({ length: 4 }, () => ({
        id: approverId,
        name: 'Jordan Lee',
        date: '2026-07-18',
      })));

      const duplicateId = await duplicateInvoice(db, sourceId, {
        year: 2026, issueDate: '2026-07-27',
        periodStart: '2026-07-20', periodEnd: '2026-07-26',
      });

      expect((await loadDraft(db, duplicateId)).lines.map((row) => ({
        type: row.type,
        mileageCents: row.mileageCents,
        id: row.mileageApproverId,
        name: row.mileageApproverName,
        date: row.mileageApprovalDate,
      })), sourceStatus).toEqual([
        { type: 'completed', mileageCents: 1800, id: null, name: '', date: '' },
        { type: 'completed', mileageCents: 0, id: null, name: '', date: '' },
        { type: 'noshow', mileageCents: 1800, id: null, name: '', date: '' },
        { type: 'noshow', mileageCents: 0, id: null, name: '', date: '' },
      ]);
    }
  });

  test('rolls back the destination invoice when copying a line fails', async () => {
    const db = await freshDb();
    const sourceId = await createDraft(db, {
      year: 2026, issueDate: '2026-07-20',
      periodStart: '2026-07-13', periodEnd: '2026-07-19',
    });
    await saveDraft(db, sourceId, {
      year: 2026, issueDate: '2026-07-20',
      periodStart: '2026-07-13', periodEnd: '2026-07-19',
      lines: [line({ position: 0 }), line({ position: 1, inspectionNumber: '87654321' })],
    });
    const invoicesBefore = await db.select('SELECT * FROM invoices ORDER BY id');
    let lineInserts = 0;
    const failingDb: Db = {
      supportsSqlTransactions: true,
      select: (sql, params) => db.select(sql, params),
      execute: (sql, params) => {
        if (/^\s*INSERT INTO line_items\b/.test(sql) && ++lineInserts === 2) {
          throw new Error('simulated line copy failure');
        }
        return db.execute(sql, params);
      },
    };

    await expect(duplicateInvoice(failingDb, sourceId, {
      year: 2026, issueDate: '2026-07-27',
      periodStart: '2026-07-20', periodEnd: '2026-07-26',
    })).rejects.toThrow('simulated line copy failure');

    expect(await db.select('SELECT * FROM invoices ORDER BY id')).toEqual(invoicesBefore);
    expect(await db.select('SELECT invoice_id, COUNT(*) AS count FROM line_items GROUP BY invoice_id'))
      .toEqual([{ invoice_id: sourceId, count: 2 }]);
  });
});

describe('yearClientBreakdown', () => {
  test('sums pre-tax subtotal per client for the year, descending', async () => {
    const db = await freshDb();
    const gm = await addEntry(db, 'clients', 'Globex Finance');
    const honda = await addEntry(db, 'clients', 'Summit Motors');
    const approverId = await addEntry(db, 'approvers', 'Jordan Lee');
    async function inv(issueDate: string, lines: LineItem[]) {
      const id = await createDraft(db, { year: 2026, issueDate, periodStart: issueDate, periodEnd: issueDate });
      await saveDraft(db, id, { year: 2026, issueDate, periodStart: issueDate, periodEnd: issueDate, lines });
      await finalizeInvoice(db, id);
    }
    await inv('2026-05-28', [
      line({ clientId: gm, clientName: 'Globex Finance', feeCents: 3800, inspectionNumber: 'GLOBEX-1', vin8: 'GLOBEX01' }),
      line({
        clientId: gm, clientName: 'Globex Finance', feeCents: 3800, mileageCents: 200,
        inspectionNumber: 'GLOBEX-2', vin8: 'GLOBEX02',
        mileageApproverId: approverId, mileageApproverName: 'Jordan Lee',
        mileageApprovalDate: '2026-05-27',
      }),
    ]);
    await inv('2026-06-10', [line({
      clientId: honda, clientName: 'Summit Motors', feeCents: 3800, inspectionNumber: 'SUMMIT-1', vin8: 'SUMMIT01',
    })]);

    const rows = await yearClientBreakdown(db, 2026);
    expect(rows).toEqual([
      { clientName: 'Globex Finance', count: 2, subtotalCents: 7800 },
      { clientName: 'Summit Motors', count: 1, subtotalCents: 3800 },
    ]);
    expect(await yearClientBreakdown(db, 2027)).toEqual([]);
  });
});

describe('range summary', () => {
  async function fin(db: Awaited<ReturnType<typeof freshDb>>, issueDate: string, clientName: string, feeCents: number) {
    const cid = await addEntry(db, 'clients', clientName);
    const id = await createDraft(db, { year: Number(issueDate.slice(0, 4)), issueDate, periodStart: issueDate, periodEnd: issueDate });
    await saveDraft(db, id, { year: Number(issueDate.slice(0, 4)), issueDate, periodStart: issueDate, periodEnd: issueDate, lines: [line({ clientId: cid, clientName, feeCents, ...unrelatedIds(issueDate) })] });
    await finalizeInvoice(db, id);
  }
  test('rollup + breakdown respect inclusive date bounds', async () => {
    const db = await freshDb();
    await fin(db, '2026-01-15', 'A Co', 3800); // in
    await fin(db, '2026-03-31', 'B Co', 2500); // in (boundary)
    await fin(db, '2026-04-01', 'C Co', 9900); // out
    const r = await rangeRollup(db, { start: '2026-01-01', end: '2026-03-31' });
    expect(r.count).toBe(2);
    // A: 3800 + 13% (494) = 4294 ; B: 2500 + 13% (325) = 2825
    expect(r.totalTaxCents).toBe(494 + 325);
    expect(r.totalBilledCents).toBe(4294 + 2825);
    const bd = await rangeClientBreakdown(db, { start: '2026-01-01', end: '2026-03-31' });
    expect(bd.map((b) => b.clientName).sort()).toEqual(['A Co', 'B Co']);
  });

  test('All time includes every finalized year and excludes void and draft invoices', async () => {
    const db = await freshDb();
    await fin(db, '2025-12-31', 'A Co', 3800);
    await fin(db, '2026-01-01', 'B Co', 2500);

    const voidId = await createDraft(db, {
      year: 2026, issueDate: '2026-02-01', periodStart: '2026-02-01', periodEnd: '2026-02-01',
    });
    await saveDraft(db, voidId, {
      year: 2026, issueDate: '2026-02-01', periodStart: '2026-02-01', periodEnd: '2026-02-01',
      lines: [line({ clientName: 'Void Co', ...unrelatedIds('2026-02-01') })],
    });
    await finalizeInvoice(db, voidId);
    await voidInvoice(db, voidId);

    await createDraft(db, {
      year: 2026, issueDate: '2026-03-01', periodStart: '2026-03-01', periodEnd: '2026-03-01',
    });

    expect((await rangeRollup(db, null)).count).toBe(2);
    expect((await rangeClientBreakdown(db, null)).map((row) => row.clientName)).toEqual(['A Co', 'B Co']);
  });

  test('uses client name as the deterministic tie-breaker', async () => {
    const db = await freshDb();
    await fin(db, '2026-01-01', 'Zulu Co', 3800);
    await fin(db, '2026-01-02', 'Alpha Co', 3800);

    expect((await rangeClientBreakdown(db, null)).map((row) => row.clientName))
      .toEqual(['Alpha Co', 'Zulu Co']);
  });
});

describe('fixed-query invoice history reads', () => {
  async function createInvoice(
    db: Awaited<ReturnType<typeof freshDb>>,
    issueDate: string,
    clientName: string,
    status: 'draft' | 'finalized' | 'void',
  ) {
    const id = await createDraft(db, {
      year: Number(issueDate.slice(0, 4)), issueDate, periodStart: issueDate, periodEnd: issueDate,
    });
    await saveDraft(db, id, {
      year: Number(issueDate.slice(0, 4)), issueDate, periodStart: issueDate, periodEnd: issueDate,
      lines: [line({ clientName, ...unrelatedIds(issueDate) })],
    });
    if (status !== 'draft') await finalizeInvoice(db, id);
    if (status === 'void') await voidInvoice(db, id);
    return id;
  }

  test('loads finalized and void invoices with status and frozen tax while excluding drafts', async () => {
    const db = await freshDb();
    await createInvoice(db, '2025-12-31', 'Older Finalized', 'finalized');
    await createInvoice(db, '2026-07-20', 'Newer Finalized', 'finalized');
    await createInvoice(db, '2026-07-19', 'Cancelled Client', 'void');
    await createInvoice(db, '2026-07-21', 'Draft Client', 'draft');

    const finalized = await listFinalizedInvoices(db);
    expect(finalized.map((row) => row.issueDate)).toEqual(['2026-07-20', '2025-12-31']);
    expect(finalized.every((row) => row.status === 'finalized')).toBe(true);
    expect(finalized.every((row) => Number.isInteger(row.taxCents) && row.taxCents > 0)).toBe(true);

    const voided = await listVoided(db);
    expect(voided).toEqual([
      expect.objectContaining({ status: 'void', issueDate: '2026-07-19', taxCents: expect.any(Number) }),
    ]);
    expect([...finalized, ...voided].some((row) => row.issueDate === '2026-07-21')).toBe(false);
  });

  test('searches finalized and void invoices but never drafts', async () => {
    const db = await freshDb();
    await createInvoice(db, '2025-07-18', 'Finalized Needle', 'finalized');
    await createInvoice(db, '2026-07-19', 'Cancelled Needle', 'void');
    await createInvoice(db, '2026-07-20', 'Draft Needle', 'draft');

    const results = await searchInvoices(db, 'Needle');
    expect(results.map((row) => row.invoiceNumber)).toEqual(['1-2026', '1-2025']);
    expect(results.map((row) => row.status)).toEqual(['void', 'finalized']);
  });

  test('listYears excludes years containing only drafts or void invoices', async () => {
    const db = await freshDb();
    await createInvoice(db, '2024-01-01', 'Draft', 'draft');
    await createInvoice(db, '2025-01-01', 'Void', 'void');
    await createInvoice(db, '2026-01-01', 'Final', 'finalized');

    expect(await listYears(db)).toEqual([2026]);
  });
});

describe('peekNextSeq', () => {
  test('previews the next seq without consuming it', async () => {
    const db = await freshDb();
    expect(await peekNextSeq(db, 2026)).toBe(1);
    expect(await peekNextSeq(db, 2026)).toBe(1); // peeking does not advance
    await allocateSeq(db, 2026); // now used 1
    expect(await peekNextSeq(db, 2026)).toBe(2);
  });
});

describe('voidInvoice', () => {
  test('marks finalized invoice void and drops it from rollups', async () => {
    const db = await freshDb();
    const id = await createDraft(db, { year: 2026, issueDate: '2026-05-28', periodStart: '2026-05-21', periodEnd: '2026-05-27' });
    await saveDraft(db, id, { year: 2026, issueDate: '2026-05-28', periodStart: '2026-05-21', periodEnd: '2026-05-27', lines: [line()] });
    await finalizeInvoice(db, id);
    expect((await yearRollup(db, 2026)).count).toBe(1);
    await voidInvoice(db, id);
    const [row] = await db.select<{ status: string }>('SELECT status FROM invoices WHERE id = ?', [id]);
    expect(row.status).toBe('void');
    expect((await yearRollup(db, 2026)).count).toBe(0);
    expect(await listInvoicesForYear(db, 2026)).toEqual([]);
  });
});

describe('cancelled (void) listing + restore', () => {
  test('void then restore round-trips through the lists and rollups', async () => {
    const db = await freshDb();
    const id = await createDraft(db, { year: 2026, issueDate: '2026-05-28', periodStart: '2026-05-21', periodEnd: '2026-05-27' });
    await saveDraft(db, id, { year: 2026, issueDate: '2026-05-28', periodStart: '2026-05-21', periodEnd: '2026-05-27', lines: [line()] });
    const snap = await finalizeInvoice(db, id);

    await voidInvoice(db, id);
    expect((await listVoided(db)).map((v) => v.invoiceNumber)).toEqual([snap.invoiceNumber]);
    expect(await listInvoicesForYear(db, 2026)).toEqual([]); // gone from active

    await unvoidInvoice(db, id);
    expect(await listVoided(db)).toEqual([]); // no longer cancelled
    expect((await listInvoicesForYear(db, 2026)).map((i) => i.invoiceNumber)).toEqual([snap.invoiceNumber]); // back, same number
    expect((await yearRollup(db, 2026)).count).toBe(1);
  });

  test('orders cancelled invoice history by number ascending within the year', async () => {
    const db = await freshDb();
    for (const issueDate of ['2026-06-30', '2026-05-01', '2026-06-01', '2025-12-31']) {
      const id = await createDraft(db, {
        year: 2026, issueDate, periodStart: issueDate, periodEnd: issueDate,
      });
      await saveDraft(db, id, {
        year: 2026, issueDate, periodStart: issueDate, periodEnd: issueDate,
        lines: [line()],
      });
      await finalizeInvoice(db, id);
      await voidInvoice(db, id);
    }

    expect((await listVoided(db)).map((invoice) => invoice.invoiceNumber))
      .toEqual(['1-2026', '2-2026', '3-2026', '1-2025']);
  });
});

describe('searchInvoices + loadBilledHistory', () => {
  async function finalizeOne(db: Awaited<ReturnType<typeof freshDb>>, over: Partial<LineItem>) {
    const id = await createDraft(db, { year: 2026, issueDate: '2026-05-28', periodStart: '2026-05-21', periodEnd: '2026-05-27' });
    await saveDraft(db, id, {
      year: 2026, issueDate: '2026-05-28', periodStart: '2026-05-21', periodEnd: '2026-05-27',
      lines: [line(over)],
    });
    return finalizeInvoice(db, id);
  }

  test('matches client, location, VIN, inspection #, and invoice number; blank/none → empty', async () => {
    const db = await freshDb();
    await finalizeOne(db, { clientName: 'Summit Motors', location: 'Riverton', vin8: 'AB12CD34', inspectionNumber: '99887766' });
    expect((await searchInvoices(db, 'Summit')).length).toBe(1);
    expect((await searchInvoices(db, 'riverton')).length).toBe(1); // case-insensitive
    expect((await searchInvoices(db, 'AB12CD34')).length).toBe(1);
    expect((await searchInvoices(db, '99887766')).length).toBe(1);
    expect((await searchInvoices(db, '1-2026')).length).toBe(1);
    expect((await searchInvoices(db, 'nope')).length).toBe(0);
    expect((await searchInvoices(db, '   ')).length).toBe(0);
    // The number as History shows it, with its # prefix.
    expect((await searchInvoices(db, '#1-2026')).length).toBe(1);
    expect((await searchInvoices(db, ' # 1-2026 ')).length).toBe(1);
    expect((await searchInvoices(db, '#')).length).toBe(0);
  });

  test('loadBilledHistory maps finalized VINs/inspection #s to invoice number; drafts excluded', async () => {
    const db = await freshDb();
    await finalizeOne(db, { vin8: 'XY12AB99', inspectionNumber: '12345678' });
    const draftId = await createDraft(db, { year: 2026, issueDate: '2026-06-01', periodStart: '2026-05-25', periodEnd: '2026-06-01' });
    await saveDraft(db, draftId, {
      year: 2026, issueDate: '2026-06-01', periodStart: '2026-05-25', periodEnd: '2026-06-01',
      lines: [line({ vin8: 'DRAFTVIN', inspectionNumber: '00000001' })],
    });
    const billed = await loadBilledHistory(db);
    expect(billed.vins['XY12AB99']).toBe('1-2026');
    expect(billed.inspections['12345678']).toBe('1-2026');
    expect(billed.vins['DRAFTVIN']).toBeUndefined();
    expect(billed.inspections['00000001']).toBeUndefined();
  });
});

describe('getInvoiceStatus + deleteVoidedInvoice', () => {
  async function finalizeOne(db: Awaited<ReturnType<typeof freshDb>>) {
    const id = await createDraft(db, { year: 2026, issueDate: '2026-05-28', periodStart: '2026-05-21', periodEnd: '2026-05-27' });
    await saveDraft(db, id, {
      year: 2026, issueDate: '2026-05-28', periodStart: '2026-05-21', periodEnd: '2026-05-27',
      lines: [line()],
    });
    await finalizeInvoice(db, id);
    return id;
  }

  test('hard-deletes a voided invoice and its line items; finalized is protected', async () => {
    const db = await freshDb();
    const id = await finalizeOne(db);
    expect(await getInvoiceStatus(db, id)).toBe('finalized');

    // refuses to delete a finalized invoice
    expect(await deleteVoidedInvoice(db, id)).toBe(false);
    expect(await getInvoiceStatus(db, id)).toBe('finalized');

    await voidInvoice(db, id);
    expect(await getInvoiceStatus(db, id)).toBe('void');
    expect(await deleteVoidedInvoice(db, id)).toBe(true);

    expect(await getInvoiceStatus(db, id)).toBeNull();
    const [{ c }] = await db.select<{ c: number }>('SELECT COUNT(*) AS c FROM line_items WHERE invoice_id = ?', [id]);
    expect(c).toBe(0);
  });
});

describe('completed-only VIN / inspection # uniqueness', () => {
  function completed(inspectionNumber: string, vin8: string): LineItem {
    return line({ inspectionNumber, vin8 });
  }

  function noShow(inspectionNumber: string, vin8: string): LineItem {
    return line({ type: 'noshow', inspectionNumber, vin8, feeCents: 2500 });
  }

  async function draftWith(
    db: Db,
    issueDate: string,
    lines: LineItem[],
    seq: number | null = null,
  ): Promise<number> {
    const year = Number(issueDate.slice(0, 4));
    const header = { year, issueDate, periodStart: issueDate, periodEnd: issueDate };
    const id = await createDraft(db, header);
    await saveDraft(db, id, { ...header, seq, lines: lines.map((row, position) => ({ ...row, position })) });
    return id;
  }

  async function finalizedWith(db: Db, issueDate: string, lines: LineItem[]) {
    const id = await draftWith(db, issueDate, lines);
    return { id, snapshot: await finalizeInvoice(db, id) };
  }

  async function replaceLines(db: Db, id: number, lines: LineItem[]): Promise<void> {
    const draft = await loadDraft(db, id);
    await saveDraft(db, id, { ...draft, lines: lines.map((row, position) => ({ ...row, position })) });
  }

  /** Every row a finalize or restore could write, to prove a rejection changed nothing. */
  async function persistedState(db: Db) {
    return {
      invoices: await db.select('SELECT * FROM invoices ORDER BY id'),
      lines: await db.select('SELECT * FROM line_items ORDER BY id'),
      counters: await db.select('SELECT * FROM year_counters ORDER BY year'),
    };
  }

  /** Runs `beforeFirstBatch` on the real database after prechecks, just before the atomic write. */
  function racing(db: Db, beforeFirstBatch: () => Promise<void>) {
    let batches = 0;
    const racingDb: Db = {
      execute: (sql, params) => db.execute(sql, params),
      select: db.select.bind(db),
      executeTransaction: async (statements) => {
        batches += 1;
        if (batches === 1) await beforeFirstBatch();
        return executeStatementsAtomically(db, statements);
      },
    };
    return { db: racingDb, batches: () => batches };
  }

  /** A pre-rule invoice row set written directly, as older app versions could have stored it. */
  async function insertLegacyInvoice(
    db: Db,
    invoice: { id: number; seq: number; status: 'finalized' | 'void'; rows: Array<[LineItem['type'], string, string]> },
  ): Promise<void> {
    await db.execute(
      `INSERT INTO invoices
         (id, year, seq, status, issue_date, period_start, period_end, finalized_at, total_cents, snapshot_json)
       VALUES (?, 2025, ?, ?, '2025-06-02', '2025-06-01', '2025-06-01', '2025-06-02', 4294, ?)`,
      [invoice.id, invoice.seq, invoice.status, JSON.stringify({ invoiceNumber: `${invoice.seq}-2025`, legacy: true })],
    );
    for (const [type, inspectionNumber, vin8] of invoice.rows) {
      // Same position on purpose: row identity is the line item id, never its position.
      await db.execute(
        `INSERT INTO line_items (invoice_id, type, position, inspection_number, vin8, fee_cents)
         VALUES (?, ?, 0, ?, ?, 3800)`,
        [invoice.id, type, inspectionNumber, vin8],
      );
    }
  }

  test('rejects a completed VIN billed on an active invoice from another year and changes nothing', async () => {
    const db = await freshDb();
    await finalizedWith(db, '2025-12-29', [completed('100', 'SAMEVIN1')]);
    const id = await draftWith(db, '2026-01-05', [completed('200', 'SAMEVIN1')]);
    const before = await persistedState(db);

    await expect(finalizeInvoice(db, id)).rejects.toThrow('VIN SAMEVIN1 was already billed on invoice #1-2025.');

    expect(await persistedState(db)).toEqual(before);
    await replaceLines(db, id, [completed('200', 'NEWVIN02')]);
    expect((await finalizeInvoice(db, id)).invoiceNumber).toBe('1-2026');
  });

  test.each([
    { kind: 'automatic', seq: null, nextNumber: '2-2026' },
    { kind: 'manual', seq: 7, nextNumber: '7-2026' },
  ])('rejects a $kind finalization reusing only an inspection # and keeps its sequence', async ({ seq, nextNumber }) => {
    const db = await freshDb();
    await finalizedWith(db, '2026-01-05', [completed('300', 'FIRSTVN1')]);
    const id = await draftWith(db, '2026-01-12', [completed('300', 'OTHERVN1')], seq);
    const before = await persistedState(db);

    await expect(finalizeInvoice(db, id)).rejects.toThrow('Inspection #300 was already billed on invoice #1-2026.');

    expect(await persistedState(db)).toEqual(before);
    await replaceLines(db, id, [completed('301', 'OTHERVN1')]);
    expect((await finalizeInvoice(db, id)).invoiceNumber).toBe(nextNumber);
  });

  test('saves duplicate completed rows in a draft but blocks them at Lock & Save', async () => {
    const db = await freshDb();
    const id = await draftWith(db, '2026-01-12', [completed('400', 'TWICEVN1'), completed('401', 'TWICEVN1')]);
    expect((await loadDraft(db, id)).lines.map((row) => row.vin8)).toEqual(['TWICEVN1', 'TWICEVN1']);
    const before = await persistedState(db);

    await expect(finalizeInvoice(db, id)).rejects.toThrow('VIN TWICEVN1 is on more than one completed row.');

    expect(await persistedState(db)).toEqual(before);
  });

  test('lets no-shows repeat freely before, beside, and after the one completed inspection', async () => {
    const db = await freshDb();
    // Repeated within one invoice, then across invoices, while the vehicle is rescheduled.
    await finalizedWith(db, '2025-11-03', [noShow('500', 'RESCHED1'), noShow('500', 'RESCHED1')]);
    await finalizedWith(db, '2025-11-10', [noShow('500', 'RESCHED1')]);
    // The completion may share an invoice with another no-show of the same vehicle.
    const done = await finalizedWith(db, '2026-01-12', [completed('500', 'RESCHED1'), noShow('500', 'RESCHED1')]);
    // A later no-show is still allowed after the completion.
    await finalizedWith(db, '2026-02-02', [noShow('500', 'RESCHED1')]);
    expect(done.snapshot.invoiceNumber).toBe('1-2026');

    const again = await draftWith(db, '2026-03-02', [completed('500', 'RESCHED1')]);
    await expect(finalizeInvoice(db, again)).rejects.toThrow('Inspection #500 was already billed on invoice #1-2026.');
  });

  test('cancelling frees identifiers, and restore refuses to bill them twice', async () => {
    const db = await freshDb();
    const original = await finalizedWith(db, '2026-03-02', [completed('600', 'VOIDVIN1')]);
    await voidInvoice(db, original.id);
    const replacement = await finalizedWith(db, '2026-03-09', [completed('600', 'VOIDVIN1')]);
    expect(replacement.snapshot.invoiceNumber).toBe('2-2026');
    const before = await persistedState(db);

    await expect(unvoidInvoice(db, original.id)).rejects.toThrow(
      "Can't restore this invoice: Inspection #600 was already billed on invoice #2-2026.",
    );

    expect(await persistedState(db)).toEqual(before);
    expect(await reprintSnapshot(db, original.id)).toEqual(original.snapshot);
    await voidInvoice(db, replacement.id);
    await unvoidInvoice(db, original.id);
    expect(await getInvoiceStatus(db, original.id)).toBe('finalized');
  });

  test('refuses to restore a legacy cancelled invoice with duplicate completed rows', async () => {
    const db = await freshDb();
    await insertLegacyInvoice(db, {
      id: 50, seq: 4, status: 'void',
      rows: [['completed', 'L-1', 'LEGACY01'], ['completed', 'L-2', 'LEGACY01']],
    });
    const before = await persistedState(db);

    await expect(unvoidInvoice(db, 50)).rejects.toThrow(
      "Can't restore this invoice: VIN LEGACY01 is on more than one completed row.",
    );

    expect(await persistedState(db)).toEqual(before);
  });

  test('restores legacy cancelled invoices without applying newer finalize requirements', async () => {
    const db = await freshDb();
    // No client, location, or date, and a no-show sharing the completed row's identifiers.
    await insertLegacyInvoice(db, {
      id: 51, seq: 5, status: 'void',
      rows: [['completed', 'L-3', 'LEGACY03'], ['noshow', 'L-3', 'LEGACY03']],
    });

    await unvoidInvoice(db, 51);

    expect(await getInvoiceStatus(db, 51)).toBe('finalized');
    expect(await reprintSnapshot(db, 51)).toEqual({ invoiceNumber: '5-2025', legacy: true });
  });

  test('keeps unrelated legacy duplicates readable without letting them block new work', async () => {
    const db = await freshDb();
    await insertLegacyInvoice(db, { id: 60, seq: 1, status: 'finalized', rows: [['completed', 'OLD-1', 'OLDDUP01']] });
    await insertLegacyInvoice(db, {
      id: 61, seq: 2, status: 'finalized',
      rows: [['completed', 'OLD-2', 'OLDDUP01'], ['completed', 'OLD-3', 'OLDDUP01']],
    });
    await insertLegacyInvoice(db, { id: 62, seq: 3, status: 'void', rows: [['completed', 'OLD-4', 'UNRELAT1']] });

    expect((await listFinalizedInvoices(db)).map((invoice) => invoice.invoiceNumber)).toEqual(['1-2025', '2-2025']);
    expect((await loadBilledHistory(db)).vins.OLDDUP01).toBe('2-2025');
    const fresh = await finalizedWith(db, '2026-04-06', [completed('NEW-1', 'NEWVIN01')]);
    expect(fresh.snapshot.invoiceNumber).toBe('1-2026');
    await unvoidInvoice(db, 62);
    expect(await getInvoiceStatus(db, 62)).toBe('finalized');

    const reuse = await draftWith(db, '2026-04-13', [completed('NEW-2', 'OLDDUP01')]);
    await expect(finalizeInvoice(db, reuse)).rejects.toThrow('VIN OLDDUP01 was already billed on invoice #2-2025.');
  });

  test.each([
    { kind: 'automatic', seq: null, nextNumber: '1-2026' },
    { kind: 'manual', seq: 7, nextNumber: '7-2026' },
  ])('atomically rejects a $kind finalization raced by another invoice billing the same VIN', async ({ seq, nextNumber }) => {
    const db = await freshDb();
    const loser = await draftWith(db, '2026-04-06', [completed('701', 'RACEVIN1')], seq);
    const winner = await draftWith(db, '2025-12-29', [completed('702', 'RACEVIN1')]);
    let afterWinner: Awaited<ReturnType<typeof persistedState>> | null = null;
    const race = racing(db, async () => {
      await finalizeInvoice(db, winner);
      afterWinner = await persistedState(db);
    });

    await expect(finalizeInvoice(race.db, loser)).rejects.toThrow('VIN RACEVIN1 was already billed on invoice #1-2025.');

    expect(race.batches()).toBe(1);
    expect(afterWinner).not.toBeNull();
    expect(await persistedState(db)).toEqual(afterWinner);
    await replaceLines(db, loser, [completed('701', 'FIXEDVN1')]);
    expect((await finalizeInvoice(db, loser)).invoiceNumber).toBe(nextNumber);
  });

  test('atomically rejects a duplicate completed row that appears after the precheck', async () => {
    const db = await freshDb();
    const id = await draftWith(db, '2026-04-06', [completed('801', 'INNERVN1')]);
    let afterInsert: Awaited<ReturnType<typeof persistedState>> | null = null;
    const race = racing(db, async () => {
      await db.execute(
        `INSERT INTO line_items (invoice_id, type, position, inspection_number, vin8, fee_cents)
         VALUES (?, 'completed', 0, '802', 'INNERVN1', 3800)`,
        [id],
      );
      afterInsert = await persistedState(db);
    });

    await expect(finalizeInvoice(race.db, id)).rejects.toThrow('VIN INNERVN1 is on more than one completed row.');

    expect(race.batches()).toBe(1);
    expect(await persistedState(db)).toEqual(afterInsert);
  });

  test('atomically rejects a restore raced by a finalization of the same VIN', async () => {
    const db = await freshDb();
    const cancelled = await finalizedWith(db, '2026-04-06', [completed('901', 'CROSSVN1')]);
    await voidInvoice(db, cancelled.id);
    const draftId = await draftWith(db, '2026-04-13', [completed('902', 'CROSSVN1')]);
    let afterFinalize: Awaited<ReturnType<typeof persistedState>> | null = null;
    const race = racing(db, async () => {
      await finalizeInvoice(db, draftId);
      afterFinalize = await persistedState(db);
    });

    await expect(unvoidInvoice(race.db, cancelled.id)).rejects.toThrow(
      "Can't restore this invoice: VIN CROSSVN1 was already billed on invoice #2-2026.",
    );

    expect(await persistedState(db)).toEqual(afterFinalize);
    expect(await getInvoiceStatus(db, cancelled.id)).toBe('void');
    expect(await reprintSnapshot(db, cancelled.id)).toEqual(cancelled.snapshot);
  });

  test('atomically rejects a finalization raced by a restore of the same VIN', async () => {
    const db = await freshDb();
    const cancelled = await finalizedWith(db, '2026-04-06', [completed('903', 'CROSSVN2')]);
    await voidInvoice(db, cancelled.id);
    const draftId = await draftWith(db, '2026-04-13', [completed('904', 'CROSSVN2')]);
    let afterRestore: Awaited<ReturnType<typeof persistedState>> | null = null;
    const race = racing(db, async () => {
      await unvoidInvoice(db, cancelled.id);
      afterRestore = await persistedState(db);
    });

    await expect(finalizeInvoice(race.db, draftId)).rejects.toThrow(
      'VIN CROSSVN2 was already billed on invoice #1-2026.',
    );

    expect(race.batches()).toBe(1);
    expect(await persistedState(db)).toEqual(afterRestore);
    expect(await getInvoiceStatus(db, cancelled.id)).toBe('finalized');
  });

  test('atomically rejects a restore when a duplicate completed row appears after the precheck', async () => {
    const db = await freshDb();
    await insertLegacyInvoice(db, { id: 70, seq: 7, status: 'void', rows: [['completed', 'L-7', 'LEGACY07']] });
    let afterInsert: Awaited<ReturnType<typeof persistedState>> | null = null;
    const race = racing(db, async () => {
      await db.execute(
        `INSERT INTO line_items (invoice_id, type, position, inspection_number, vin8, fee_cents)
         VALUES (70, 'completed', 0, 'L-7', 'LEGACY08', 3800)`,
      );
      afterInsert = await persistedState(db);
    });

    await expect(unvoidInvoice(race.db, 70)).rejects.toThrow(
      "Can't restore this invoice: Inspection #L-7 is on more than one completed row.",
    );

    expect(await persistedState(db)).toEqual(afterInsert);
  });

  test('restore refuses invoices that are not cancelled instead of reporting success', async () => {
    const db = await freshDb();
    const active = await finalizedWith(db, '2026-04-06', [completed('A-1', 'ACTIVEV1')]);
    const draftId = await draftWith(db, '2026-04-13', [completed('A-2', 'DRAFTVN1')]);
    const before = await persistedState(db);

    await expect(unvoidInvoice(db, active.id)).rejects.toThrow('Only cancelled invoices can be restored.');
    await expect(unvoidInvoice(db, draftId)).rejects.toThrow('Only cancelled invoices can be restored.');
    await expect(unvoidInvoice(db, 999)).rejects.toThrow('This invoice no longer exists.');

    expect(await persistedState(db)).toEqual(before);
  });

  test('restore keeps an arbitrary SQL failure instead of relabelling it as a duplicate', async () => {
    const db = await freshDb();
    const cancelled = await finalizedWith(db, '2026-04-06', [completed('B-1', 'SQLFAIL1')]);
    await voidInvoice(db, cancelled.id);
    await db.execute(`CREATE TRIGGER fail_invoice_restore
      BEFORE UPDATE ON invoices
      WHEN NEW.status = 'finalized'
      BEGIN
        SELECT RAISE(FAIL, 'injected restore failure');
      END`);

    await expect(unvoidInvoice(db, cancelled.id)).rejects.toThrow(/injected restore failure/);

    expect(await getInvoiceStatus(db, cancelled.id)).toBe('void');
  });

  test('duplicating and reprinting stay permissive while the copy must change its completed identifiers', async () => {
    const db = await freshDb();
    const source = await finalizedWith(db, '2026-04-06', [completed('C-1', 'COPYVIN1'), noShow('C-2', 'COPYVIN2')]);

    const copyId = await duplicateInvoice(db, source.id, {
      year: 2026, issueDate: '2026-04-13', periodStart: '2026-04-07', periodEnd: '2026-04-13',
    });

    expect((await loadDraft(db, copyId)).lines.map((row) => [row.type, row.inspectionNumber, row.vin8])).toEqual([
      ['completed', 'C-1', 'COPYVIN1'],
      ['noshow', 'C-2', 'COPYVIN2'],
    ]);
    await expect(finalizeInvoice(db, copyId)).rejects.toThrow('Inspection #C-1 was already billed on invoice #1-2026.');
    expect(await reprintSnapshot(db, source.id)).toEqual(source.snapshot);
    await replaceLines(db, copyId, [completed('C-3', 'COPYVIN3'), noShow('C-2', 'COPYVIN2')]);
    expect((await finalizeInvoice(db, copyId)).invoiceNumber).toBe('2-2026');
  });

  test('billed history holds only completed rows, keyed safely for prototype-like identifiers', async () => {
    const db = await freshDb();
    await finalizedWith(db, '2026-05-04', [completed('__proto__', 'PROTO001'), noShow('NS-1', 'NOSHOW01')]);

    const billed = await loadBilledHistory(db);

    expect(Object.prototype.hasOwnProperty.call(billed.inspections, '__proto__')).toBe(true);
    expect(billed.inspections['__proto__']).toBe('1-2026');
    expect(billed.inspections['NS-1']).toBeUndefined();
    expect(billed.vins['NOSHOW01']).toBeUndefined();
    expect(billed.inspections['constructor']).toBeUndefined();
    const inherited = await draftWith(db, '2026-05-11', [completed('constructor', 'PROTO002')]);
    expect((await finalizeInvoice(db, inherited)).invoiceNumber).toBe('2-2026');
    const reused = await draftWith(db, '2026-05-18', [completed('__proto__', 'PROTO003')]);
    await expect(finalizeInvoice(db, reused)).rejects.toThrow('Inspection #__proto__ was already billed on invoice #1-2026.');
  });
});
