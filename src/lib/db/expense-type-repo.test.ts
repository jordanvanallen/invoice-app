import { describe, expect, test } from 'vitest';
import { createSqlJsDb } from './sqljs-adapter';
import { runMigrations } from './migrate';
import {
  addExpenseType,
  assignExpenseItemType,
  assignExpenseItemTypes,
  deleteExpenseTypeIfUnused,
  listExpenseTypes,
  renameExpenseType,
  setExpenseTypeActive,
} from './expense-type-repo';
import {
  createExpenseDraft,
  duplicateExpenseReport,
  expenseSummaryForRange,
  finalizeExpenseReport,
  loadExpenseDraft,
  reprintExpenseSnapshot,
  saveExpenseDraft,
  voidExpenseReport,
} from './expense-repo';
import type { Db } from './db';
import type { ExpenseCategory, ExpenseItem, LegacyExpenseSnapshot } from '../expense/types';

async function freshDb() {
  const db = await createSqlJsDb();
  await runMigrations(db);
  return db;
}

const header = { year: 2026, reportDate: '2026-07-15', periodStart: '2026-07-01', periodEnd: '2026-07-15' };

const item = (over: Partial<ExpenseItem> = {}): ExpenseItem => ({
  position: 0, category: 'vehicle', date: '2026-07-02', description: 'Fuel fill-up', amountCents: 5_000, ...over,
});

async function typeId(db: Db, category: ExpenseCategory, name: string): Promise<number> {
  const type = (await listExpenseTypes(db)).find((entry) => entry.category === category && entry.name === name);
  if (!type) throw new Error(`missing starter type ${name}`);
  return type.id;
}

async function draftWith(db: Db, items: ExpenseItem[], seq = 1): Promise<number> {
  const id = await createExpenseDraft(db, header);
  await saveExpenseDraft(db, id, { ...header, seq, items });
  return id;
}

describe('expense type list', () => {
  test('starts with the starter types, Vehicle first, each section by name', async () => {
    const types = await listExpenseTypes(await freshDb());

    expect(types.filter((type) => type.category === 'vehicle').map((type) => type.name)).toEqual([
      'Fuel', 'Insurance', 'Licence & registration', 'Parking & tolls', 'Repairs & maintenance', 'Tires',
    ]);
    expect(types.map((type) => type.category)).toEqual([
      ...Array(6).fill('vehicle'), ...Array(5).fill('general'),
    ]);
    expect(types.every((type) => type.active)).toBe(true);
  });

  test('adds a type to one section and reuses a name already there, switching it back on', async () => {
    const db = await freshDb();
    const carWash = await addExpenseType(db, 'vehicle', '  Car wash ');
    await setExpenseTypeActive(db, carWash, false);
    expect((await listExpenseTypes(db, { activeOnly: true })).map((type) => type.name)).not.toContain('Car wash');

    expect(await addExpenseType(db, 'vehicle', 'CAR WASH')).toBe(carWash);

    const listed = (await listExpenseTypes(db)).filter((type) => type.name.toLowerCase() === 'car wash');
    expect(listed).toEqual([{ id: carWash, category: 'vehicle', name: 'Car wash', active: true }]);
    // The same name can exist in the other section as its own type.
    expect(await addExpenseType(db, 'general', 'Car wash')).not.toBe(carWash);
    await expect(addExpenseType(db, 'vehicle', '   ')).rejects.toThrow('Name is required.');
  });

  test('renames a type but not onto another name in the same section', async () => {
    const db = await freshDb();
    const tires = await typeId(db, 'vehicle', 'Tires');

    await renameExpenseType(db, tires, 'Tires & wheels');
    expect((await listExpenseTypes(db)).find((type) => type.id === tires)?.name).toBe('Tires & wheels');
    await expect(renameExpenseType(db, tires, 'fuel'))
      .rejects.toThrow('An expense type named "fuel" already exists in this section.');
    await expect(renameExpenseType(db, tires, ' ')).rejects.toThrow('Name is required.');
    // A General/Admin type may share the name.
    await renameExpenseType(db, await typeId(db, 'general', 'Office supplies'), 'Fuel');
  });

  test('a name is a label: at most 60 characters, for a new type or a new name', async () => {
    const db = await freshDb();
    const sixty = 'Professional development, courses and certification renewals';
    expect(sixty.length).toBe(60);
    const id = await addExpenseType(db, 'general', `  ${sixty}  `);
    expect((await listExpenseTypes(db)).find((type) => type.id === id)?.name).toBe(sixty);

    await expect(addExpenseType(db, 'general', `${sixty}!`))
      .rejects.toThrow('An expense type name can be at most 60 characters.');
    const tires = await typeId(db, 'vehicle', 'Tires');
    await expect(renameExpenseType(db, tires, 'T'.repeat(61)))
      .rejects.toThrow('An expense type name can be at most 60 characters.');
    expect((await listExpenseTypes(db)).find((type) => type.id === tires)?.name).toBe('Tires');
    // Counted as the text boxes count: an emoji takes the room of two letters.
    await renameExpenseType(db, tires, '🚗'.repeat(30));
    await expect(renameExpenseType(db, tires, `${'🚗'.repeat(30)}!`)).rejects.toThrow('at most 60 characters');
  });

  test('a longer name saved before the limit is left alone and can still be switched back on', async () => {
    const db = await freshDb();
    const long = 'A type named before there was any limit on how long a name could be, kept as it is';
    await db.execute('INSERT INTO expense_types (category, name, name_key) VALUES (?, ?, ?)', ['vehicle', long, long.toLowerCase()]);
    const entry = (await listExpenseTypes(db)).find((type) => type.name === long);
    if (!entry) throw new Error('fixture');
    await setExpenseTypeActive(db, entry.id, false);

    // Adding the same name again reuses it, as for any other name.
    expect(await addExpenseType(db, 'vehicle', long.toUpperCase())).toBe(entry.id);
    expect((await listExpenseTypes(db)).find((type) => type.id === entry.id)).toMatchObject({ name: long, active: true });
    // It can be renamed to something shorter, not to something as long.
    await expect(renameExpenseType(db, entry.id, `${long}.`)).rejects.toThrow('at most 60 characters');
    await renameExpenseType(db, entry.id, 'Named before the limit');
  });

  test('deletes an unused type and clears it from drafts', async () => {
    const db = await freshDb();
    const tires = await typeId(db, 'vehicle', 'Tires');
    const id = await draftWith(db, [item({ typeId: tires })]);

    expect(await deleteExpenseTypeIfUnused(db, tires)).toBe(true);

    expect((await listExpenseTypes(db)).some((type) => type.id === tires)).toBe(false);
    expect((await loadExpenseDraft(db, id)).items).toEqual([item()]);
  });

  test('keeps a type that a locked or cancelled report uses', async () => {
    const db = await freshDb();
    const tires = await typeId(db, 'vehicle', 'Tires');
    const id = await draftWith(db, [item({ typeId: tires })]);
    await finalizeExpenseReport(db, id);

    expect(await deleteExpenseTypeIfUnused(db, tires)).toBe(false);
    await voidExpenseReport(db, id);
    expect(await deleteExpenseTypeIfUnused(db, tires)).toBe(false);
    expect((await listExpenseTypes(db)).some((type) => type.id === tires)).toBe(true);
  });
});

describe('expense rows and their type', () => {
  test('saves, loads, finalizes, and duplicates a row with its type', async () => {
    const db = await freshDb();
    const tires = await typeId(db, 'vehicle', 'Tires');
    const phone = await typeId(db, 'general', 'Phone & internet');
    const items = [
      item({ position: 0, description: 'Four winter tires', amountCents: 116_400, typeId: tires }),
      item({ position: 1, description: 'Car wash', amountCents: 2_200 }),
      item({ position: 2, category: 'general', description: 'Cell phone', amountCents: 6_500, typeId: phone }),
    ];
    const id = await draftWith(db, items);
    expect((await loadExpenseDraft(db, id)).items).toEqual(items);

    const snapshot = await finalizeExpenseReport(db, id);

    // The locked copy has the printed fields only: a type is never frozen into it.
    expect(snapshot.items.every((row) => !('typeId' in row))).toBe(true);
    expect(JSON.stringify(await reprintExpenseSnapshot(db, id))).not.toContain('typeId');
    const stored = await db.select<{ description: string; type_id: number | null }>(
      'SELECT description, type_id FROM expense_items WHERE expense_report_id = ? ORDER BY position',
      [id],
    );
    expect(stored).toEqual([
      { description: 'Car wash', type_id: null },
      { description: 'Four winter tires', type_id: tires },
      { description: 'Cell phone', type_id: phone },
    ]);

    const copy = await duplicateExpenseReport(db, id, header);
    expect((await loadExpenseDraft(db, copy)).items.map((row) => row.typeId ?? null)).toEqual([null, tires, phone]);
  });

  test('saves a row with no type when its type is gone or belongs to the other section', async () => {
    const db = await freshDb();
    const phone = await typeId(db, 'general', 'Phone & internet');
    const id = await draftWith(db, [
      item({ position: 0, typeId: 9_999 }),
      item({ position: 1, description: 'Wrong section', typeId: phone }),
    ]);

    expect((await loadExpenseDraft(db, id)).items.map((row) => row.typeId ?? null)).toEqual([null, null]);
  });
});

describe('summary rows carry section and type', () => {
  test('a sectioned report reports each row under its own section with its current type name', async () => {
    const db = await freshDb();
    const tires = await typeId(db, 'vehicle', 'Tires');
    const id = await draftWith(db, [
      item({ position: 0, description: 'Four winter tires', typeId: tires }),
      item({ position: 1, category: 'general', description: 'Printer ink' }),
    ]);
    await finalizeExpenseReport(db, id);
    await renameExpenseType(db, tires, 'Tires & wheels');

    const { items } = await expenseSummaryForRange(db, null);

    expect(items.map(({ description, section, sectionLocked, typeId: type, typeName }) => (
      { description, section, sectionLocked, typeId: type, typeName }
    ))).toEqual([
      { description: 'Four winter tires', section: 'vehicle', sectionLocked: true, typeId: tires, typeName: 'Tires & wheels' },
      { description: 'Printer ink', section: 'general', sectionLocked: true, typeId: null, typeName: '' },
    ]);
  });

  test('a description that quotes the snapshot version text does not make an old report look sectioned', async () => {
    const db = await freshDb();
    const legacy = {
      reportNumber: '1-2026', seq: 1, year: 2026, reportDate: '2026-06-30',
      items: [{ position: 0, date: '2026-06-02', description: 'Note "snapshotVersion":2', amountCents: 500 }],
      totalCents: 500,
    };
    await db.execute(
      `INSERT INTO expense_reports (id, year, seq, status, report_date, total_cents, snapshot_json)
       VALUES (1, 2026, 1, 'finalized', '2026-06-30', 500, ?)`,
      [JSON.stringify(legacy)],
    );
    await db.execute(
      `INSERT INTO expense_items (expense_report_id, position, date, description, amount_cents)
       VALUES (1, 0, '2026-06-02', 'Note "snapshotVersion":2', 500)`,
    );

    const { items } = await expenseSummaryForRange(db, null);
    expect(items.map(({ section, sectionLocked }) => ({ section, sectionLocked })))
      .toEqual([{ section: null, sectionLocked: false }]);
  });
});

describe('giving a locked expense a type', () => {
  const legacy: LegacyExpenseSnapshot = {
    reportNumber: '2-2026', seq: 2, year: 2026, reportDate: '2026-06-30',
    periodStart: '2026-06-01', periodEnd: '2026-06-30',
    inspectorName: 'North Star', inspectorAddress: '1 Main', inspectorNumber: 'ON-7', logoDataUrl: '',
    items: [{ position: 0, date: '2026-06-02', description: 'Fuel', amountCents: 5_000 }],
    totalCents: 5_000,
  };

  /** A report locked before sections existed: its row carries only the 'general' default. */
  async function legacyReport(db: Db): Promise<number> {
    await db.execute(
      `INSERT INTO expense_reports
         (id, year, seq, status, report_date, period_start, period_end, total_cents, snapshot_json)
       VALUES (50, 2026, 2, 'finalized', '2026-06-30', '2026-06-01', '2026-06-30', 5000, ?)`,
      [JSON.stringify(legacy)],
    );
    const result = await db.execute(
      `INSERT INTO expense_items (expense_report_id, position, date, description, amount_cents)
       VALUES (50, 0, '2026-06-02', 'Fuel', 5000)`,
    );
    return result.lastInsertId as number;
  }

  async function sectionedItem(db: Db): Promise<{ reportId: number; itemId: number }> {
    const reportId = await draftWith(db, [item()], 7);
    await finalizeExpenseReport(db, reportId);
    const [{ id }] = await db.select<{ id: number }>(
      'SELECT id FROM expense_items WHERE expense_report_id = ?',
      [reportId],
    );
    return { reportId, itemId: id };
  }

  test('an older report row is unsorted until a type sorts it into that type’s section', async () => {
    const db = await freshDb();
    const itemId = await legacyReport(db);
    const fuel = await typeId(db, 'vehicle', 'Fuel');
    expect((await expenseSummaryForRange(db, null)).items[0]).toMatchObject({ section: null, typeId: null });

    await assignExpenseItemType(db, itemId, fuel);

    expect((await expenseSummaryForRange(db, null)).items[0]).toMatchObject({
      section: 'vehicle', sectionLocked: false, typeId: fuel, typeName: 'Fuel',
    });
    // The locked copy, and so the printout, is exactly as it was.
    expect(await reprintExpenseSnapshot(db, 50)).toEqual(legacy);

    await assignExpenseItemType(db, itemId, null);
    expect((await expenseSummaryForRange(db, null)).items[0]).toMatchObject({ section: null, typeId: null });
  });

  test('a sectioned report row takes a type from its own section only', async () => {
    const db = await freshDb();
    const { reportId, itemId } = await sectionedItem(db);
    const before = JSON.stringify(await reprintExpenseSnapshot(db, reportId));

    await expect(assignExpenseItemType(db, itemId, await typeId(db, 'general', 'Office supplies')))
      .rejects.toThrow("Choose a type from this expense's own section.");
    await assignExpenseItemType(db, itemId, await typeId(db, 'vehicle', 'Fuel'));

    expect((await expenseSummaryForRange(db, null)).items[0]).toMatchObject({
      section: 'vehicle', sectionLocked: true, typeName: 'Fuel',
    });
    expect(JSON.stringify(await reprintExpenseSnapshot(db, reportId))).toBe(before);
  });

  test('refuses a draft row, a missing row, and a missing type', async () => {
    const db = await freshDb();
    const draftId = await draftWith(db, [item()]);
    const [{ id: draftItem }] = await db.select<{ id: number }>(
      'SELECT id FROM expense_items WHERE expense_report_id = ?',
      [draftId],
    );
    const fuel = await typeId(db, 'vehicle', 'Fuel');

    await expect(assignExpenseItemType(db, draftItem, fuel)).rejects.toThrow(/unfinished report/);
    await expect(assignExpenseItemType(db, 9_999, fuel)).rejects.toThrow('This expense no longer exists.');
    const { itemId } = await sectionedItem(db);
    await expect(assignExpenseItemType(db, itemId, 9_999)).rejects.toThrow('This expense type no longer exists.');
  });

  test('several expenses are given their types at once, and only where each may take it', async () => {
    const db = await freshDb();
    const legacyItem = await legacyReport(db);
    const { reportId, itemId: sectioned } = await sectionedItem(db);
    const draftId = await draftWith(db, [item()]);
    const [{ id: draftItem }] = await db.select<{ id: number }>(
      'SELECT id FROM expense_items WHERE expense_report_id = ?',
      [draftId],
    );
    const fuel = await typeId(db, 'vehicle', 'Fuel');
    const office = await typeId(db, 'general', 'Office supplies');
    const before = JSON.stringify(await reprintExpenseSnapshot(db, reportId));

    // The older row takes Fuel and moves to Vehicle; the sectioned Vehicle row refuses a General
    // type; a draft row, a missing row and a missing type are passed over.
    await expect(assignExpenseItemTypes(db, [
      { itemId: legacyItem, typeId: fuel },
      { itemId: sectioned, typeId: office },
      { itemId: draftItem, typeId: fuel },
      { itemId: 9_999, typeId: fuel },
      { itemId: sectioned, typeId: 9_999 },
    ])).resolves.toBe(1);

    const rows = await db.select<{ id: number; type_id: number | null; category: string }>(
      'SELECT id, type_id, category FROM expense_items ORDER BY id',
    );
    expect(rows.find((row) => row.id === legacyItem)).toMatchObject({ type_id: fuel, category: 'vehicle' });
    expect(rows.find((row) => row.id === sectioned)).toMatchObject({ type_id: null, category: 'vehicle' });
    expect(rows.find((row) => row.id === draftItem)).toMatchObject({ type_id: null });
    expect(JSON.stringify(await reprintExpenseSnapshot(db, reportId))).toBe(before);
    expect(await reprintExpenseSnapshot(db, 50)).toEqual(legacy);

    // A type already chosen is never replaced, nor is a type no longer in use handed out.
    await expect(assignExpenseItemTypes(db, [{ itemId: legacyItem, typeId: office }])).resolves.toBe(0);
    await db.execute('UPDATE expense_types SET active = 0 WHERE id = ?', [fuel]);
    await expect(assignExpenseItemTypes(db, [{ itemId: sectioned, typeId: fuel }])).resolves.toBe(0);
    await expect(assignExpenseItemTypes(db, [])).resolves.toBe(0);
  });
});
