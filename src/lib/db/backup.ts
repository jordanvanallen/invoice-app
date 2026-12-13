/** Escape a filesystem path for safe inclusion in a single-quoted SQL string literal. */
export function escapeSqlitePath(path: string): string {
  return path.replace(/'/g, "''");
}

/**
 * Build a `VACUUM INTO` statement that writes a single, consistent copy of the
 * database to `path` (safe regardless of WAL state). Executed by the production
 * adapter in Plan 3.
 */
export function vacuumIntoSql(path: string): string {
  return `VACUUM INTO '${escapeSqlitePath(path)}'`;
}

const two = (value: number) => String(value).padStart(2, '0');

/** Local YYYY-MM-DD (not UTC) so file names match the person's calendar day. */
export function localDateStamp(now: Date): string {
  return `${now.getFullYear()}-${two(now.getMonth() + 1)}-${two(now.getDate())}`;
}

/** The day's backup file: one per day, replaced by a later backup the same day. */
export function datedBackupName(now: Date): string {
  return `invoice-backup-${localDateStamp(now)}.db`;
}

export const DATED_BACKUP_RE = /^invoice-backup-\d{4}-\d{2}-\d{2}\.db$/;

/**
 * The copy of the current data made before a restore. The time is part of the
 * name so that no two restores share a file: a safety copy is never replaced.
 */
export function safetyCopyName(now: Date): string {
  return `invoice-before-restore-${localDateStamp(now)}-${two(now.getHours())}${two(now.getMinutes())}${two(now.getSeconds())}.db`;
}

/** Run on startup; expect a single row whose value is 'ok'. */
export const INTEGRITY_CHECK_SQL = 'PRAGMA integrity_check';
