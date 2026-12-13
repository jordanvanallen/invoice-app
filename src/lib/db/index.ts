import { writable } from 'svelte/store';
import { invoke } from '@tauri-apps/api/core';
import type { Db } from './db';
import { createTauriDb } from './tauri-adapter';
import { runMigrations } from './migrate';
import { INTEGRITY_CHECK_SQL } from './backup';
import { appDataSwapFiles, applyPendingRestore, type AppliedRestore } from './restore-swap';
import { errorMessage } from '../ui/errorMessage';

const LIVE_DB = 'sqlite:invoice.db';

let dbPromise: Promise<Db> | null = null;

/**
 * Set when a restore that was staged before this launch could not be used and
 * the previous data was put back. Shown once, in the app shell.
 */
export const restoreNotice = writable('');

/** Open the live database, bring it up to the current schema, and check it. */
async function openChecked(): Promise<Db> {
  const db = await createTauriDb(LIVE_DB);
  try {
    await runMigrations(db);
    const rows = await db.select<{ integrity_check: string }>(INTEGRITY_CHECK_SQL);
    if (rows[0]?.integrity_check !== 'ok') {
      throw new Error(`Database integrity check failed: ${rows[0]?.integrity_check ?? 'unknown'}`);
    }
    return db;
  } catch (error) {
    // Let go of the file so it can be replaced.
    await db.close().catch(() => {});
    throw error;
  }
}

/**
 * If a restore was staged before the last relaunch, swap it in, and keep the
 * previous database until the restored one has opened, upgraded and passed its
 * check. If it does not, the previous database is put back and opened instead.
 */
async function openAfterPendingRestore(): Promise<Db> {
  let applied: AppliedRestore | null;
  try {
    const files = await appDataSwapFiles().catch(() => null); // null outside the desktop app
    applied = files ? await applyPendingRestore(files) : null;
  } catch (error) {
    // Do not open anything: with the files part-way through a swap, opening
    // would create a new, empty database where the real one belongs. The next
    // launch picks the swap up where it stopped.
    throw new Error(
      `The restore could not be finished (${errorMessage(error)}). Your data has not been lost. `
      + 'Close the app and open it again.',
    );
  }
  if (!applied) return openChecked();

  let db: Db;
  try {
    db = await openChecked();
  } catch (error) {
    try {
      await applied.rollback();
    } catch (rollbackError) {
      throw new Error(
        `The backup could not be opened (${errorMessage(error)}), and your previous data could not be put back yet `
        + `(${errorMessage(rollbackError)}). It has not been lost. Close the app and open it again.`,
      );
    }
    restoreNotice.set(
      `The backup could not be used (${errorMessage(error)}), so nothing was restored. Your data is as it was.`,
    );
    return openChecked();
  }
  await applied.commit().catch(() => {}); // a leftover is cleared at the next launch
  return db;
}

/** Open the on-disk DB once, run migrations, verify integrity. Memoized. */
export function getDb(): Promise<Db> {
  if (!dbPromise) dbPromise = openAfterPendingRestore();
  return dbPromise;
}

/**
 * Write a consistent copy of the live database to `dir/fileName` and return
 * its path. The native side accepts only the app's backup file names, writes
 * the copy under an in-progress name and moves it into place when complete,
 * and runs one copy at a time. With `keepDated`, older dated backups beyond
 * that many are removed afterwards.
 */
export async function copyLiveDatabase(dir: string, fileName: string, keepDated?: number): Promise<string> {
  await getDb();
  return invoke<string>('copy_sqlite_database', { db: LIVE_DB, dir, fileName, keepDated });
}

/** Names of the dated backups in `dir`, oldest first. */
export function listDatedBackups(dir: string): Promise<string[]> {
  return invoke<string[]>('list_dated_backups', { dir });
}
