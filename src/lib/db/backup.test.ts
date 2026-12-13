import { test, expect, describe } from 'vitest';
import { createSqlJsDb } from './sqljs-adapter';
import { runMigrations } from './migrate';
import { readFileSync } from 'node:fs';
import { vacuumIntoSql, INTEGRITY_CHECK_SQL, escapeSqlitePath, datedBackupName, safetyCopyName, DATED_BACKUP_RE } from './backup';

describe('backup helpers', () => {
  test('escapeSqlitePath doubles single quotes', () => {
    expect(escapeSqlitePath("/tmp/o'brien/backup.db")).toBe("/tmp/o''brien/backup.db");
  });

  test('vacuumIntoSql builds a quoted VACUUM INTO statement', () => {
    expect(vacuumIntoSql('/data/backup.db')).toBe("VACUUM INTO '/data/backup.db'");
  });

  test('integrity check on a migrated db reports ok', async () => {
    const db = await createSqlJsDb();
    await runMigrations(db);
    const rows = await db.select<{ integrity_check: string }>(INTEGRITY_CHECK_SQL);
    expect(rows[0].integrity_check).toBe('ok');
  });
});

describe('backup file names', () => {
  // Local time, as the person's calendar shows it.
  const when = new Date(2026, 11, 3, 9, 5, 7);

  test('the dated backup is one file per day', () => {
    expect(datedBackupName(when)).toBe('invoice-backup-2026-12-03.db');
    expect(datedBackupName(when)).toMatch(DATED_BACKUP_RE);
  });

  test('each safety copy has its own name, so one is never written over another', () => {
    expect(safetyCopyName(when)).toBe('invoice-before-restore-2026-12-03-090507.db');
    expect(safetyCopyName(new Date(2026, 11, 3, 9, 5, 8))).not.toBe(safetyCopyName(when));
    // Not mistaken for a dated backup, so pruning never removes it.
    expect(safetyCopyName(when)).not.toMatch(DATED_BACKUP_RE);
  });

  test('the names are the ones the native copy command accepts', () => {
    const native = readFileSync(new URL('../../../src-tauri/src/backup.rs', import.meta.url), 'utf8');
    expect(native).toContain('"invoice-backup-####-##-##.db"');
    expect(native).toContain('"invoice-before-restore-####-##-##-######.db"');
  });
});

describe('closing a database', () => {
  // tauri-plugin-sql's close() with no name closes EVERY open database. Checking
  // a backup file opens a second database; closing it that way shut down the
  // live one, so the safety copy before a restore silently failed.
  const source = (file: string) => readFileSync(new URL(file, import.meta.url), 'utf8');

  test('the adapter closes only its own database', () => {
    const adapter = source('./tauri-adapter.ts');
    expect(adapter).toContain('await raw.close(dbFile);');
    expect(adapter).not.toMatch(/\.close\(\s*\)/);
  });

  test('checking a backup closes the candidate through the adapter', () => {
    const restore = source('../stores/restore.ts');
    expect(restore).toContain('await candidateDb.close();');
    expect(restore).not.toContain('.raw.');
  });

  test('a failed safety copy stops the restore unless the person chooses to continue', () => {
    const restore = source('../stores/restore.ts');
    expect(restore).toContain('throw new SafetyCopyError(errorMessage(error));');
    expect(restore.indexOf('throw new SafetyCopyError')).toBeLessThan(restore.indexOf('await stagePendingRestore('));
    expect(restore.indexOf('await stagePendingRestore(')).toBeGreaterThan(0);
    expect(source('../components/RestoreBackup.svelte')).toContain("step = e instanceof SafetyCopyError ? 'no-copy' :");
  });

  test('what is restored is the backup that was checked, and a restart that fails withdraws it or says so', () => {
    const restore = source('../stores/restore.ts');
    expect(restore).toContain('return { check, backup: check.ok ? { bytes } : null };');
    expect(restore).toContain("await invoke('cancel_staged_restore');");
    expect(restore).toContain('throw new RestoreWaitingError(errorMessage(error));');
    // And the whole app stops taking input, not only the Backups page.
    expect(restore).toContain('restoreWaiting.set(errorMessage(error));');
    expect(source('../../routes/+layout.svelte')).toContain('{#if $restoreWaiting}');
    expect(source('../components/RestoreBackup.svelte')).toContain("e instanceof RestoreWaitingError ? 'waiting'");
    expect(source('../components/RestoreBackup.svelte')).toContain('await commitRestore(checked, { withoutSafetyCopy });');
  });

  test('backups are copied natively, not through the scoped filesystem plugin', () => {
    const backup = source('../stores/backup.ts');
    expect(backup).toContain('await copyLiveDatabase(await backupFolder(), datedBackupName(new Date()), KEEP_BACKUPS);');
    expect(backup).not.toContain('plugin-fs');
    expect(source('./index.ts')).toContain("invoke<string>('copy_sqlite_database', { db: LIVE_DB, dir, fileName, keepDated })");
  });

  test('the swap at startup is native, and its commands are the ones registered', () => {
    const index = source('./index.ts');
    const native = readFileSync(new URL('../../../src-tauri/src/lib.rs', import.meta.url), 'utf8');
    for (const command of ['begin_restore_at_startup', 'confirm_restore', 'reject_restore']) {
      expect(index).toContain(`'${command}'`);
      expect(native).toContain(`restore::${command}`);
    }
    expect(native).toContain('restore::cancel_staged_restore');
    // The names staging writes are the names the native side reads.
    const restoreRs = readFileSync(new URL('../../../src-tauri/src/restore.rs', import.meta.url), 'utf8');
    for (const name of ['restore-pending.db', 'restore-staging.db', 'restore-candidate.db', 'sqlite:invoice.db']) {
      expect(restoreRs).toContain(`"${name}"`);
    }
  });
});
