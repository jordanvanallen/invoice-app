import { createTauriDb } from '../db/tauri-adapter';
import { copyLiveDatabase, restoreWaiting } from '../db';
import { validateBackup, type BackupCheck } from '../db/restore';
import { invoke } from '@tauri-apps/api/core';
import { CANDIDATE_FILE, appDataStagingFiles, stagePendingRestore } from '../db/restore-swap';
import { safetyCopyName } from '../db/backup';
import { errorMessage } from '../ui/errorMessage';
import { getBackupFolder } from './prefs';

/** Let the user pick a .db backup file. Returns its absolute path, or null if cancelled. */
export async function pickBackupFile(): Promise<string | null> {
  const { open } = await import('@tauri-apps/plugin-dialog');
  const picked = await open({
    multiple: false,
    directory: false,
    title: 'Choose your backup file (invoice-backup-YYYY-MM-DD.db)',
    filters: [{ name: 'Invoice backup', extensions: ['db'] }],
  });
  return typeof picked === 'string' ? picked : null;
}

/**
 * A backup that passed its checks, held in memory. What is restored is exactly
 * these bytes: not whatever file is at the picked path, or in the checking
 * copy, by the time the person confirms.
 */
export interface CheckedBackup {
  readonly bytes: Uint8Array;
}

/** The copy of the current data could not be written, so nothing was restored. */
export class SafetyCopyError extends Error {
  constructor(reason: string) {
    super(reason);
    this.name = 'SafetyCopyError';
  }
}

/**
 * The app could not restart itself, and the staged restore could not be
 * withdrawn either: it will be applied the next time the app starts.
 */
export class RestoreWaitingError extends Error {
  constructor(reason: string) {
    super(reason);
    this.name = 'RestoreWaitingError';
  }
}

/**
 * One check or restore at a time, across visits to the Backups page. The page
 * can be left and reopened while a restore is still saving its safety copy;
 * a second one starting then would share the same working files.
 */
let busy = false;

async function exclusively<T>(work: () => Promise<T>): Promise<T> {
  if (busy) {
    throw new Error('A backup is still being checked or restored. Wait for it to finish, then try again.');
  }
  busy = true;
  try {
    return await work();
  } finally {
    busy = false;
  }
}

async function removeCandidate(): Promise<void> {
  const { appConfigDir, join } = await import('@tauri-apps/api/path');
  const { remove } = await import('@tauri-apps/plugin-fs');
  const candidate = await join(await appConfigDir(), CANDIDATE_FILE);
  for (const suffix of ['', '-wal', '-shm', '-journal']) await remove(candidate + suffix).catch(() => {});
}

/**
 * Read the picked file, and check a private copy of it in its OWN connection —
 * the live database is never touched. On success the result carries the bytes
 * that were checked, for commitRestore().
 */
export function validateBackupFile(sourcePath: string): Promise<{ check: BackupCheck; backup: CheckedBackup | null }> {
  return exclusively(async () => {
    const { appConfigDir, join } = await import('@tauri-apps/api/path');
    const { readFile, writeFile } = await import('@tauri-apps/plugin-fs');
    const bytes = await readFile(sourcePath);
    // Drop any stale copy and its journal so they can't replay onto this one.
    await removeCandidate();
    await writeFile(await join(await appConfigDir(), CANDIDATE_FILE), bytes);

    const candidateDb = await createTauriDb(`sqlite:${CANDIDATE_FILE}`);
    try {
      const check = await validateBackup(candidateDb);
      return { check, backup: check.ok ? { bytes } : null };
    } finally {
      // Closes the candidate only; the live database stays open.
      try { await candidateDb.close(); } catch { /* ignore */ }
      await removeCandidate().catch(() => {});
    }
  });
}

/**
 * Restore a checked backup: save the CURRENT data as a safety copy, stage the
 * backup, then relaunch so it is swapped in at startup (see db/restore-swap).
 *
 * The safety copy gets a name of its own each time
 * (invoice-before-restore-DATE-TIME.db), so it can never overwrite an earlier
 * safety copy — which may be the very file being restored.
 *
 * If the safety copy cannot be written this throws SafetyCopyError and restores
 * nothing, because the restore screen promises that copy. The person can then
 * choose to go ahead anyway (`withoutSafetyCopy`), which is the way out when
 * the current data is too damaged to copy.
 */
export function commitRestore(backup: CheckedBackup, options: { withoutSafetyCopy?: boolean } = {}): Promise<void> {
  return exclusively(async () => {
    if (!options.withoutSafetyCopy) {
      try {
        const { downloadDir } = await import('@tauri-apps/api/path');
        await copyLiveDatabase(getBackupFolder() || (await downloadDir()), safetyCopyName(new Date()));
      } catch (error) {
        throw new SafetyCopyError(errorMessage(error));
      }
    }

    await stagePendingRestore(await appDataStagingFiles(), backup.bytes);
    try {
      const { relaunch } = await import('@tauri-apps/plugin-process');
      await relaunch();
    } catch (error) {
      // Not restarting must not leave the restore waiting for some later launch,
      // when it would replace whatever has been entered in the meantime.
      try {
        await invoke('cancel_staged_restore');
      } catch {
        // Blocks the whole app, not just this page: see the app shell.
        restoreWaiting.set(errorMessage(error));
        throw new RestoreWaitingError(errorMessage(error));
      }
      throw new Error(`The app could not restart to finish the restore, so nothing was changed: ${errorMessage(error)}`);
    }
  });
}
