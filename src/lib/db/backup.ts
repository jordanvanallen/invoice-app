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

/** The file operations writeDatabaseCopy needs (tauri-plugin-fs in the app). */
export interface CopyFileOps {
  join(dir: string, name: string): Promise<string>;
  remove(path: string): Promise<void>;
  rename(from: string, to: string): Promise<void>;
}

/** Name of the in-progress file for a copy that will be called `name`. */
export function partialCopyName(name: string): string {
  return name.replace(/\.db$/, '') + '.partial.db';
}

/** Copies still being written; each new one waits for the one before it. */
let copyQueue: Promise<unknown> = Promise.resolve();

/**
 * Write a consistent copy of the database to `dir/name` and return its path.
 * The copy is made under a temporary name and only then moved into place, so
 * a file that already has that name survives until the new copy is complete.
 * (VACUUM INTO refuses to overwrite; deleting the old file first would lose
 * it whenever the copy then failed.)
 *
 * Copies run one at a time. Lock & Save backs up in the background, and Back
 * up now can be clicked while it runs; two copies sharing one temporary file
 * could otherwise each undo the other's work. If the move into place fails the
 * existing file is left alone, because it may be a newer, good copy.
 */
export function writeDatabaseCopy(
  db: { execute(sql: string): Promise<unknown> },
  files: CopyFileOps,
  dir: string,
  name: string,
): Promise<string> {
  const copy = copyQueue.then(async () => {
    const path = await files.join(dir, name);
    const partial = await files.join(dir, partialCopyName(name));
    await files.remove(partial).catch(() => {}); // left over from an interrupted copy
    await db.execute(vacuumIntoSql(partial));
    await files.rename(partial, path); // replaces an existing file on every platform the app runs on
    return path;
  });
  copyQueue = copy.catch(() => {}); // a failed copy must not block the next one
  return copy;
}

/** Run on startup; expect a single row whose value is 'ok'. */
export const INTEGRITY_CHECK_SQL = 'PRAGMA integrity_check';
