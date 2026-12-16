import type { Db } from './db';
import { executeStatementsAtomically } from './db';
import { isExpenseCategory } from '../expense/category';
import type { ExpenseCategory, ExpenseType } from '../expense/types';

interface ExpenseTypeRow {
  id: number;
  category: string;
  name: string;
  active: number;
}

/**
 * The most characters a type's name may have. A type is a label ("Fuel",
 * "Office supplies"): it heads a group in every report and sits beside each
 * expense in the editor, and past about this length it crowds both.
 * A name saved before this limit existed is left as it is.
 */
export const EXPENSE_TYPE_NAME_MAX = 60;

/** (Counted as a text box's `maxlength` counts, so that the boxes and this agree: an emoji is two.) */
function tooLong(name: string): boolean {
  return name.length > EXPENSE_TYPE_NAME_MAX;
}

const TOO_LONG = `An expense type name can be at most ${EXPENSE_TYPE_NAME_MAX} characters.`;

function nameKey(name: string): string {
  return name.trim().toLowerCase();
}

function toExpenseType(row: ExpenseTypeRow): ExpenseType {
  if (!isExpenseCategory(row.category)) {
    throw new Error(`Expense type "${row.name}" is in an unknown section ("${row.category}").`);
  }
  return { id: row.id, category: row.category, name: row.name, active: row.active === 1 };
}

/** Expense types, Vehicle first then General/Admin, each section by name. */
export async function listExpenseTypes(
  db: Db,
  opts: { activeOnly?: boolean } = {},
): Promise<ExpenseType[]> {
  const rows = await db.select<ExpenseTypeRow>(
    `SELECT id, category, name, active FROM expense_types
      ${opts.activeOnly ? 'WHERE active = 1' : ''}
      ORDER BY CASE category WHEN 'vehicle' THEN 0 ELSE 1 END, name COLLATE NOCASE, id`,
  );
  return rows.map(toExpenseType);
}

/**
 * Add a type to one section and return its id. A name already in that section
 * (ignoring case) is reused and switched back on instead of duplicated.
 */
export async function addExpenseType(db: Db, category: ExpenseCategory, name: string): Promise<number> {
  const trimmed = name.trim();
  if (!trimmed) throw new Error('Name is required.');
  if (!isExpenseCategory(category)) throw new Error('Choose the Vehicle or General/Admin section.');
  const key = nameKey(trimmed);
  if (tooLong(trimmed)) {
    // (A name that long already in the section can still be switched back on by adding it again.)
    const [already] = await db.select<{ id: number }>(
      'SELECT id FROM expense_types WHERE category = ? AND name_key = ?',
      [category, key],
    );
    if (!already) throw new Error(TOO_LONG);
  }
  await db.execute(
    `INSERT INTO expense_types (category, name, name_key) VALUES (?, ?, ?)
     ON CONFLICT(category, name_key) DO UPDATE SET active = 1`,
    [category, trimmed, key],
  );
  const [entry] = await db.select<{ id: number }>(
    'SELECT id FROM expense_types WHERE category = ? AND name_key = ?',
    [category, key],
  );
  if (!entry) throw new Error('Failed to add expense type.');
  return entry.id;
}

export async function renameExpenseType(db: Db, id: number, name: string): Promise<void> {
  const trimmed = name.trim();
  if (!trimmed) throw new Error('Name is required.');
  if (tooLong(trimmed)) throw new Error(TOO_LONG);
  const key = nameKey(trimmed);
  const [existing] = await db.select<{ id: number }>(
    `SELECT other.id FROM expense_types other
       JOIN expense_types mine ON mine.id = ? AND mine.category = other.category
      WHERE other.name_key = ? AND other.id != ?`,
    [id, key, id],
  );
  if (existing) throw new Error(`An expense type named "${trimmed}" already exists in this section.`);
  await db.execute('UPDATE expense_types SET name = ?, name_key = ? WHERE id = ?', [trimmed, key, id]);
}

export async function setExpenseTypeActive(db: Db, id: number, active: boolean): Promise<void> {
  await db.execute('UPDATE expense_types SET active = ? WHERE id = ?', [active ? 1 : 0, id]);
}

const USED_ON_LOCKED_REPORT_SQL = `EXISTS (
  SELECT 1 FROM expense_items ei JOIN expense_reports er ON er.id = ei.expense_report_id
   WHERE ei.type_id = ? AND er.status != 'draft')`;

/**
 * Delete a type only if no finalized or cancelled report uses it. Drafts don't
 * block deletion: their rows simply go back to having no type. Returns false
 * (and does nothing) when a locked report uses it, so callers can deactivate instead.
 */
export async function deleteExpenseTypeIfUnused(db: Db, id: number): Promise<boolean> {
  const usedOnLockedReport = async (): Promise<boolean> => {
    const [row] = await db.select<{ used: number }>(`SELECT ${USED_ON_LOCKED_REPORT_SQL} AS used`, [id]);
    return row?.used === 1;
  };
  if (await usedOnLockedReport()) return false;
  try {
    await executeStatementsAtomically(db, [
      {
        sql: `UPDATE expense_items SET type_id = NULL
               WHERE type_id = ? AND expense_report_id IN
                 (SELECT id FROM expense_reports WHERE status = 'draft')`,
        params: [id],
      },
      {
        sql: `DELETE FROM expense_types WHERE id = ? AND NOT ${USED_ON_LOCKED_REPORT_SQL}`,
        params: [id, id],
        expectedRowsAffected: 1,
      },
    ]);
    return true;
  } catch (error) {
    if (await usedOnLockedReport()) return false;
    throw error;
  }
}

/**
 * Give one expense on a locked (finalized or cancelled) report a type, or clear
 * it with `null`. Only the summary grouping changes: the report's saved copy,
 * and so its printout, is untouched.
 *
 * A report that froze its sections keeps each row in its section, so the type
 * must come from that section. On an older report the type also decides the
 * row's section.
 */
export async function assignExpenseItemType(db: Db, itemId: number, typeId: number | null): Promise<void> {
  const [item] = await db.select<{ category: string; status: string; sectioned: number }>(
    `SELECT ei.category, er.status,
            instr(COALESCE(er.snapshot_json, ''), '"snapshotVersion":2') > 0 AS sectioned
       FROM expense_items ei JOIN expense_reports er ON er.id = ei.expense_report_id
      WHERE ei.id = ?`,
    [itemId],
  );
  if (!item) throw new Error('This expense no longer exists.');
  if (item.status === 'draft') {
    throw new Error('This expense is on an unfinished report. Change its type in the expense report.');
  }
  if (typeId === null) {
    await db.execute('UPDATE expense_items SET type_id = NULL WHERE id = ?', [itemId]);
    return;
  }
  const [type] = await db.select<{ category: string }>(
    'SELECT category FROM expense_types WHERE id = ?',
    [typeId],
  );
  if (!type) throw new Error('This expense type no longer exists.');
  if (item.sectioned && type.category !== item.category) {
    throw new Error("Choose a type from this expense's own section.");
  }
  const result = await db.execute(
    `UPDATE expense_items SET type_id = ?, category = ?
      WHERE id = ? AND EXISTS (SELECT 1 FROM expense_types WHERE id = ?)`,
    [typeId, type.category, itemId, typeId],
  );
  if (result.rowsAffected !== 1) throw new Error('This expense type no longer exists.');
}

/**
 * Give several expenses on locked reports a type in one step: the types the
 * app suggests from their descriptions, once the person agrees to them.
 * All or nothing. An expense is only changed while it still has no type, so a
 * choice made by hand is never overwritten, and only by a type it may take
 * (see `assignExpenseItemType`): one in use, and from its own section when its
 * report froze sections. Resolves to how many expenses were given a type.
 */
export async function assignExpenseItemTypes(
  db: Db,
  choices: ReadonlyArray<{ itemId: number; typeId: number }>,
): Promise<number> {
  if (choices.length === 0) return 0;
  const results = await executeStatementsAtomically(db, choices.map(({ itemId, typeId }) => ({
    sql: `UPDATE expense_items
             SET type_id = ?, category = (SELECT category FROM expense_types WHERE id = ?)
           WHERE id = ? AND type_id IS NULL
             AND EXISTS (SELECT 1 FROM expense_reports er
                          WHERE er.id = expense_items.expense_report_id AND er.status <> 'draft')
             AND EXISTS (SELECT 1 FROM expense_types et
                          WHERE et.id = ? AND et.active = 1
                            AND (et.category = expense_items.category
                                 OR NOT EXISTS (SELECT 1 FROM expense_reports er
                                                 WHERE er.id = expense_items.expense_report_id
                                                   AND instr(COALESCE(er.snapshot_json, ''), '"snapshotVersion":2') > 0)))`,
    params: [typeId, typeId, itemId, typeId],
  })));
  return results.reduce((count, result) => count + result.rowsAffected, 0);
}
