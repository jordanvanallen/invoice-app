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

/**
 * Write a consistent copy of the database to `dir/name` and return its path.
 * The copy is made under a temporary name and only then moved into place, so
 * a file that already has that name survives until the new copy is complete.
 * (VACUUM INTO refuses to overwrite; deleting the old file first would lose
 * it whenever the copy then failed.)
 */
export async function writeDatabaseCopy(
  db: { execute(sql: string): Promise<unknown> },
  files: CopyFileOps,
  dir: string,
  name: string,
): Promise<string> {
  const path = await files.join(dir, name);
  const partial = await files.join(dir, partialCopyName(name));
  await files.remove(partial).catch(() => {}); // left over from an interrupted copy
  await db.execute(vacuumIntoSql(partial));
  try {
    await files.rename(partial, path);
  } catch {
    // Some systems won't rename over an existing file. The new copy is
    // complete at this point, so the old one can go.
    await files.remove(path).catch(() => {});
    await files.rename(partial, path);
  }
  return path;
}

/** Run on startup; expect a single row whose value is 'ok'. */
export const INTEGRITY_CHECK_SQL = 'PRAGMA integrity_check';
