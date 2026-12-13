import { test, expect, describe } from 'vitest';
import { createSqlJsDb } from './sqljs-adapter';
import { runMigrations } from './migrate';
import { readFileSync } from 'node:fs';
import { vacuumIntoSql, INTEGRITY_CHECK_SQL, escapeSqlitePath, writeDatabaseCopy, partialCopyName } from './backup';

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

/** An in-memory folder: VACUUM INTO creates a file, and refuses to overwrite one. */
function fakeFolder(initial: string[] = []) {
  const files = new Set(initial);
  const log: string[] = [];
  let failVacuum = false;
  let failFirstRename = false;
  return {
    files,
    log,
    failVacuum: () => { failVacuum = true; },
    failFirstRename: () => { failFirstRename = true; },
    db: {
      async execute(sql: string) {
        const path = /^VACUUM INTO '(.*)'$/.exec(sql)?.[1];
        if (!path) throw new Error(`unexpected SQL: ${sql}`);
        log.push(`vacuum ${path}`);
        if (failVacuum) throw new Error('attempted to acquire a connection on a closed pool');
        if (files.has(path)) throw new Error('output file already exists');
        files.add(path);
      },
    },
    ops: {
      join: async (dir: string, name: string) => `${dir}/${name}`,
      remove: async (path: string) => {
        log.push(`remove ${path}`);
        if (!files.delete(path)) throw new Error('no such file');
      },
      rename: async (from: string, to: string) => {
        log.push(`rename ${from} -> ${to}`);
        if (failFirstRename) { failFirstRename = false; throw new Error('destination exists'); }
        if (!files.delete(from)) throw new Error('no such file');
        files.add(to);
      },
    },
  };
}

describe('writeDatabaseCopy', () => {
  const name = 'invoice-backup-2026-12-13.db';
  const path = `/backups/${name}`;
  const partial = '/backups/invoice-backup-2026-12-13.partial.db';

  test('the in-progress name is not picked up as a dated backup', () => {
    expect(partialCopyName(name)).toBe('invoice-backup-2026-12-13.partial.db');
    expect(partialCopyName(name)).not.toMatch(/^invoice-backup-\d{4}-\d{2}-\d{2}\.db$/);
  });

  test('writes the copy under a temporary name, then moves it into place', async () => {
    const folder = fakeFolder();
    await expect(writeDatabaseCopy(folder.db, folder.ops, '/backups', name)).resolves.toBe(path);
    expect([...folder.files]).toEqual([path]);
    expect(folder.log).toEqual([`remove ${partial}`, `vacuum ${partial}`, `rename ${partial} -> ${path}`]);
  });

  test('replaces an existing file of the same name', async () => {
    const folder = fakeFolder([path]);
    await writeDatabaseCopy(folder.db, folder.ops, '/backups', name);
    expect([...folder.files]).toEqual([path]);
    expect(folder.log).not.toContain(`remove ${path}`);
  });

  test('keeps the existing file when the copy fails', async () => {
    const folder = fakeFolder([path]);
    folder.failVacuum();
    await expect(writeDatabaseCopy(folder.db, folder.ops, '/backups', name)).rejects.toThrow('closed pool');
    expect([...folder.files]).toEqual([path]);
    expect(folder.log).not.toContain(`remove ${path}`);
  });

  test('clears a leftover in-progress file from an interrupted copy', async () => {
    const folder = fakeFolder([partial]);
    await writeDatabaseCopy(folder.db, folder.ops, '/backups', name);
    expect([...folder.files]).toEqual([path]);
  });

  test('leaves the existing file alone when the move into place fails', async () => {
    const folder = fakeFolder([path]);
    folder.failFirstRename();
    await expect(writeDatabaseCopy(folder.db, folder.ops, '/backups', name)).rejects.toThrow('destination exists');
    expect(folder.files.has(path)).toBe(true);
    expect(folder.log).not.toContain(`remove ${path}`);
  });

  test('overlapping copies run one after the other and leave one good file', async () => {
    // Lock & Save backs up in the background while Back up now is clicked.
    const folder = fakeFolder([path]);
    let release = () => {};
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const slowDb = {
      async execute(sql: string) {
        await folder.db.execute(sql);
        await gate; // the first copy is paused after writing its temporary file
      },
    };
    const first = writeDatabaseCopy(slowDb, folder.ops, '/backups', name);
    const second = writeDatabaseCopy(folder.db, folder.ops, '/backups', name);
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(folder.log.filter((entry) => entry.startsWith('vacuum'))).toHaveLength(1); // second has not started
    release();
    await expect(Promise.all([first, second])).resolves.toEqual([path, path]);
    expect([...folder.files]).toEqual([path]);
    expect(folder.log.filter((entry) => entry.startsWith('rename'))).toHaveLength(2);
    expect(folder.log).not.toContain(`remove ${path}`);
  });

  test('a failed copy does not block the next one', async () => {
    const folder = fakeFolder();
    folder.failVacuum();
    await expect(writeDatabaseCopy(folder.db, folder.ops, '/backups', name)).rejects.toThrow();
    const ok = fakeFolder();
    await expect(writeDatabaseCopy(ok.db, ok.ops, '/backups', name)).resolves.toBe(path);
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
    expect(restore.indexOf('throw new SafetyCopyError')).toBeLessThan(restore.indexOf('PENDING_FILE), bytes'));
    expect(source('../components/RestoreBackup.svelte')).toContain("step = e instanceof SafetyCopyError ? 'no-copy' : 'error';");
  });
});
