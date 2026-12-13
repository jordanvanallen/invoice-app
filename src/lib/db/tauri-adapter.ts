import Database from '@tauri-apps/plugin-sql';
import { invoke } from '@tauri-apps/api/core';
import type { Db, DbResult, DbStatement } from './db';

/** Rewrite positional `?` placeholders to `$1, $2, …` for tauri-plugin-sql. */
function toNumbered(sql: string): string {
  let i = 0;
  return sql.replace(/\?/g, () => `$${++i}`);
}

/**
 * Production Db backed by tauri-plugin-sql. Loads (and the plugin creates) the
 * on-disk sqlite file in the app's data dir, keyed by the bundle identifier.
 */
export async function createTauriDb(dbFile = 'sqlite:invoice.db'): Promise<Db & { close(): Promise<void> }> {
  const raw = await Database.load(dbFile);
  return {
    /**
     * Close THIS database only. The plugin's close() without a name shuts down
     * every open database, including the live one the rest of the app is using.
     */
    async close(): Promise<void> {
      await raw.close(dbFile);
    },
    async executeTransaction(statements: DbStatement[]): Promise<DbResult[]> {
      return invoke<DbResult[]>('execute_sqlite_transaction', {
        db: dbFile,
        statements: statements.map((statement) => ({
          sql: statement.sql,
          params: statement.params ?? [],
          expectedRowsAffected: statement.expectedRowsAffected,
        })),
      });
    },
    async execute(sql: string, params: unknown[] = []): Promise<DbResult> {
      const r = await raw.execute(toNumbered(sql), params as unknown[]);
      return { rowsAffected: r.rowsAffected, lastInsertId: r.lastInsertId };
    },
    async select<T = Record<string, unknown>>(sql: string, params: unknown[] = []): Promise<T[]> {
      return raw.select<T[]>(toNumbered(sql), params as unknown[]);
    },
  };
}
