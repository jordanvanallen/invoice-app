import { writable } from 'svelte/store';
import { copyLiveDatabase, listDatedBackups } from '../db';
import { DATED_BACKUP_RE, datedBackupName } from '../db/backup';
import { getBackupFolder } from './prefs';
import { errorMessage } from '../ui/errorMessage';

/** Human-readable time of the last successful backup this session (null = none yet). */
export const lastBackupAt = writable<string | null>(null);
export const backupFailed = writable<boolean>(false);
export const backupError = writable<string>('');

/** Keep this many daily backups before pruning the oldest. */
const KEEP_BACKUPS = 14;

async function backupFolder(): Promise<string> {
  const { downloadDir } = await import('@tauri-apps/api/path');
  return getBackupFolder() || (await downloadDir());
}

/**
 * Write a consistent copy of the database to the backup folder as a DATED file
 * (invoice-backup-YYYY-MM-DD.db) — one per day — and prune to the most recent
 * KEEP_BACKUPS. Rolling history means a single corrupt write can't wipe the
 * last good copy, and a failed backup leaves today's earlier file in place.
 * The copy is made natively, so it works in any folder the person chose,
 * including one on another drive. Best-effort: never throws.
 */
export async function backupNow(): Promise<boolean> {
  try {
    await copyLiveDatabase(await backupFolder(), datedBackupName(new Date()), KEEP_BACKUPS);
    lastBackupAt.set(new Date().toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }));
    backupFailed.set(false);
    backupError.set('');
    return true;
  } catch (e) {
    backupFailed.set(true);
    backupError.set(errorMessage(e));
    return false;
  }
}

/** The date (YYYY-MM-DD) of the newest dated backup in the folder, or null if none. */
export async function latestBackupDate(): Promise<string | null> {
  try {
    const newest = (await listDatedBackups(await backupFolder())).filter((name) => DATED_BACKUP_RE.test(name)).at(-1);
    return newest ? newest.slice('invoice-backup-'.length, 'invoice-backup-'.length + 10) : null;
  } catch {
    return null;
  }
}
