/**
 * Swap-on-launch for backup restore. The restore flow stages a validated backup
 * as PENDING_FILE and relaunches; the swap runs at startup BEFORE the database
 * is opened, so no connection holds the file being replaced.
 *
 * Every step is a rename, so a crash or a full disk at any point leaves either
 * the old data or the new data whole, never half of one:
 *
 * - The backup is written under STAGING_FILE, read back and compared, and only
 *   then renamed to PENDING_FILE. A short write can never be taken for a
 *   backup that is ready to apply.
 * - At startup the current database is renamed aside (ASIDE_FILE, with its
 *   -wal and -shm), and the pending file is renamed into its place.
 * - The caller then opens and upgrades the new database. Only when that has
 *   worked is the old one removed (`commit`). If it fails, the old one is put
 *   back (`rollback`).
 */
export const CANDIDATE_FILE = 'restore-candidate.db';
export const STAGING_FILE = 'restore-staging.db';
export const PENDING_FILE = 'restore-pending.db';
export const LIVE_FILE = 'invoice.db';
export const ASIDE_FILE = 'invoice-replaced.db';

/** SQLite keeps recent changes beside the main file under these suffixes. */
const PARTS = ['', '-wal', '-shm'] as const;

/** The file operations the swap needs, on names inside the app's data folder. */
export interface SwapFiles {
  exists(name: string): Promise<boolean>;
  rename(from: string, to: string): Promise<void>;
  remove(name: string): Promise<void>;
  readFile(name: string): Promise<Uint8Array>;
  writeFile(name: string, bytes: Uint8Array): Promise<void>;
}

/** A swap that has been made but not yet confirmed by opening the new database. */
export interface AppliedRestore {
  /** The new database opened and upgraded: drop the old one. */
  commit(): Promise<void>;
  /** The new database could not be used: put the old one back. */
  rollback(): Promise<void>;
}

function sameBytes(left: Uint8Array, right: Uint8Array): boolean {
  if (left.length !== right.length) return false;
  for (let index = 0; index < left.length; index += 1) {
    if (left[index] !== right[index]) return false;
  }
  return true;
}

async function removeIfPresent(files: SwapFiles, name: string): Promise<void> {
  if (await files.exists(name)) await files.remove(name);
}

/**
 * Remove a database, main file LAST. While the old database is being dropped,
 * its main file is what says "a swap is waiting to be confirmed"; side files
 * of it left without that main file can then only mean an unfinished rollback.
 */
async function removeDatabase(files: SwapFiles, name: string): Promise<void> {
  for (const part of [...PARTS].reverse()) await removeIfPresent(files, name + part);
}

/**
 * Stage `bytes` (a validated backup) to be swapped in at the next launch.
 * Throws, leaving nothing staged, if the file cannot be written in full.
 */
export async function stagePendingRestore(files: SwapFiles, bytes: Uint8Array): Promise<void> {
  await removeIfPresent(files, PENDING_FILE);
  await removeIfPresent(files, STAGING_FILE);
  await files.writeFile(STAGING_FILE, bytes);
  if (!sameBytes(await files.readFile(STAGING_FILE), bytes)) {
    await removeIfPresent(files, STAGING_FILE).catch(() => {});
    throw new Error('The backup could not be copied into place in full. The disk may be full. Nothing was changed.');
  }
  await files.rename(STAGING_FILE, PENDING_FILE);
}

/** Withdraw a staged restore so it is not applied at a later launch. */
export async function cancelPendingRestore(files: SwapFiles): Promise<void> {
  await removeIfPresent(files, PENDING_FILE);
  await removeIfPresent(files, STAGING_FILE);
}

function appliedRestore(files: SwapFiles): AppliedRestore {
  return {
    async commit() {
      await removeDatabase(files, ASIDE_FILE);
    },
    async rollback() {
      // The main file goes last on the way out and first on the way back, so
      // an interruption never leaves a main file paired with the other's -wal.
      await removeDatabase(files, LIVE_FILE);
      for (const part of PARTS) {
        if (await files.exists(ASIDE_FILE + part)) await files.rename(ASIDE_FILE + part, LIVE_FILE + part);
      }
    },
  };
}

/**
 * Apply a staged restore, or finish one that an earlier launch began. Returns
 * null when there was nothing to apply. Otherwise the new database is in place
 * and the caller must `commit` once it has opened, or `rollback` if it cannot.
 */
export async function applyPendingRestore(files: SwapFiles): Promise<AppliedRestore | null> {
  let pending: boolean;
  let aside: boolean;
  let live: boolean;
  try {
    pending = await files.exists(PENDING_FILE);
    aside = await files.exists(ASIDE_FILE);
    live = await files.exists(LIVE_FILE);
  } catch {
    // The folder cannot even be looked at (it may not exist yet on a first
    // run). Nothing has been touched, so there is nothing to finish.
    return null;
  }
  // Never finished being written, or only ever a copy for checking.
  await removeIfPresent(files, STAGING_FILE).catch(() => {});
  await removeIfPresent(files, CANDIDATE_FILE).catch(() => {});

  if (!pending) {
    if (!aside) {
      // A rollback that stopped after the main file was back: bring the rest of it home.
      for (const part of PARTS.slice(1)) {
        if (!(await files.exists(ASIDE_FILE + part))) continue;
        if (live && !(await files.exists(LIVE_FILE + part))) await files.rename(ASIDE_FILE + part, LIVE_FILE + part);
        else await files.remove(ASIDE_FILE + part);
      }
      return null;
    }
    if (live) return appliedRestore(files); // swapped last time, but never confirmed: check it now
    // Stopped between moving the old database out and the new one in, and the
    // new one is gone: the old database is the only data there is.
    await appliedRestore(files).rollback();
    return null;
  }

  if (aside && live) {
    // Left over from an earlier restore that finished; the live file is the current data.
    await removeDatabase(files, ASIDE_FILE);
  }
  if (await files.exists(ASIDE_FILE)) {
    // An earlier launch moved the main file aside and stopped. Whatever is
    // still beside the live name belongs with it.
    for (const part of PARTS.slice(1)) {
      if (!(await files.exists(LIVE_FILE + part))) continue;
      if (await files.exists(ASIDE_FILE + part)) await files.remove(LIVE_FILE + part);
      else await files.rename(LIVE_FILE + part, ASIDE_FILE + part);
    }
  } else {
    for (const part of PARTS) {
      if (await files.exists(LIVE_FILE + part)) await files.rename(LIVE_FILE + part, ASIDE_FILE + part);
    }
  }
  const applied = appliedRestore(files);
  try {
    await files.rename(PENDING_FILE, LIVE_FILE);
  } catch (error) {
    await applied.rollback();
    throw error;
  }
  return applied;
}

/**
 * The swap's file operations on the app's data folder (Tauri only). A rename
 * is retried briefly: right after a relaunch on Windows the previous instance
 * may not have let go of the database file yet.
 */
export async function appDataSwapFiles(): Promise<SwapFiles> {
  const { appConfigDir, join } = await import('@tauri-apps/api/path');
  const fs = await import('@tauri-apps/plugin-fs');
  const dir = await appConfigDir();
  const at = (name: string) => join(dir, name);
  return {
    exists: async (name) => fs.exists(await at(name)),
    remove: async (name) => fs.remove(await at(name)),
    readFile: async (name) => fs.readFile(await at(name)),
    writeFile: async (name, bytes) => fs.writeFile(await at(name), bytes),
    rename: async (from, to) => {
      const [source, target] = [await at(from), await at(to)];
      for (let attempt = 1; ; attempt += 1) {
        try {
          await fs.rename(source, target);
          return;
        } catch (error) {
          if (attempt >= 8) throw error;
          await new Promise((resolve) => setTimeout(resolve, 250));
        }
      }
    },
  };
}
