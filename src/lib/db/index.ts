import { writable } from 'svelte/store';
import { invoke, isTauri } from '@tauri-apps/api/core';
import type { Db } from './db';
import { createTauriDb } from './tauri-adapter';
import { runMigrations } from './migrate';
import { INTEGRITY_CHECK_SQL } from './backup';
import { openAfterStartupRestore, type StartupRestore } from './startup-restore';

const LIVE_DB = 'sqlite:invoice.db';

let dbPromise: Promise<Db> | null = null;

/**
 * Set when a restore that was staged before this launch could not be used and
 * the previous data was put back. Shown once, in the app shell.
 */
export const restoreNotice = writable('');

/** Set when a restore staged before this launch has just replaced the data. Shown once, in the app shell. */
export const restoreDone = writable('');

/**
 * Set when a restore is staged but the app could not restart itself to apply
 * it, nor withdraw it. The app shell then shows only this, so that nothing is
 * entered into books the next start will replace.
 */
export const restoreWaiting = writable('');

/** Open the live database, bring it up to the current schema, and check it. */
async function openChecked(): Promise<Db & { close(): Promise<void> }> {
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
 * Open the database, first letting the native side apply a restore that was
 * staged before the last relaunch (see ./startup-restore).
 */
function openAfterPendingRestore(): Promise<Db> {
  if (!isTauri()) return openChecked(); // nothing can be staged outside the desktop app
  return openAfterStartupRestore({
    begin: () => invoke<StartupRestore>('begin_restore_at_startup'),
    open: openChecked,
    confirm: () => invoke<void>('confirm_restore'),
    reject: () => invoke<boolean>('reject_restore'),
    notify: (message) => restoreNotice.set(message),
    restored: (message) => restoreDone.set(message),
  });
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
