import { writable } from 'svelte/store';
import { invoke, isTauri } from '@tauri-apps/api/core';
import type { Db } from './db';
import { createTauriDb } from './tauri-adapter';
import { runMigrations } from './migrate';
import { INTEGRITY_CHECK_SQL } from './backup';
import { openAfterStartupRestore, type StartupRestore } from './startup-restore';
import { validateBackup } from './restore';

const LIVE_DB = 'sqlite:invoice.db';

let dbPromise: Promise<Db> | null = null;

/**
 * Set when a restore that was staged before this launch could not be used and
 * the previous data was put back. Shown once, in the app shell.
 */
export const restoreNotice = keptUntilDismissed('invoice.restoreNotice');

/** Set when a restore staged before this launch has just replaced the data. Shown once, in the app shell. */
export const restoreDone = keptUntilDismissed('invoice.restoreDone');

/**
 * The person has read that their backup was restored. Only now is the native
 * note of it removed (see `restore-unannounced` in src-tauri/src/restore.rs):
 * until then, a start that finds the message gone for any reason says it again.
 */
export function dismissRestoreDone(): void {
  restoreDone.set('');
  if (isTauri()) void invoke<void>('restore_announced').catch(() => { /* said again at the next start */ });
}

/**
 * A message that stays until the person dismisses it (sets it to ''), even if
 * the page is reloaded or the app closed before they have seen it: what
 * happened to their data at one start is not found out again at the next.
 */
function keptUntilDismissed(key: string) {
  let kept = '';
  try { kept = localStorage.getItem(key) ?? ''; } catch { /* no storage here: say it this once */ }
  const store = writable(kept);
  store.subscribe((message) => {
    try {
      if (message) localStorage.setItem(key, message);
      else localStorage.removeItem(key);
    } catch { /* as above */ }
  });
  return store;
}

/**
 * Set when a restore is staged but the app could not restart itself to apply
 * it, nor withdraw it. The app shell then shows only this, so that nothing is
 * entered into books the next start will replace.
 */
export const restoreWaiting = writable('');

/** Open the live database, bring it up to the current schema, and check it. */
async function openChecked(restoredBackup = false): Promise<Db & { close(): Promise<void> }> {
  const db = await createTauriDb(LIVE_DB);
  try {
    if (restoredBackup) {
      // The check the Backups screen makes before it stages a file, made again on the file
      // that arrived: before the upgrade, which would turn an empty file into empty books.
      const check = await validateBackup(db);
      if (!check.ok) throw new Error((check.reason ?? 'the file is not an Invoice Maker backup').replace(/\.$/, ''));
    }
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
    open: () => openChecked(),
    openRestored: () => openChecked(true),
    confirm: () => invoke<void>('confirm_restore'),
    reject: () => invoke<boolean>('reject_restore'),
    // A restore that went through makes what an earlier start warned of out of date. A warning
    // does not take away news of a restore that has not been read yet: it is shown after it.
    notify: (message) => restoreNotice.set(message),
    restored: (message) => { restoreNotice.set(''); restoreDone.set(message); },
    restoredEarlier: (message) => restoreDone.update((waiting) => waiting || message),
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
