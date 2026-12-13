/**
 * Staging a backup to be restored. The restore flow writes the checked backup
 * here as PENDING_FILE and relaunches; the swap itself is done natively at
 * startup, before the database is opened (see src-tauri/src/restore.rs).
 *
 * The backup is written under STAGING_FILE, read back and compared, and only
 * then renamed to PENDING_FILE, so a short write can never be taken for a
 * backup that is ready to apply.
 */
export const CANDIDATE_FILE = 'restore-candidate.db';
export const STAGING_FILE = 'restore-staging.db';
export const PENDING_FILE = 'restore-pending.db';

/** The file operations staging needs, on names inside the app's data folder. */
export interface StagingFiles {
  /** Move `from` to `to`, replacing whatever is at `to`. */
  rename(from: string, to: string): Promise<void>;
  remove(name: string): Promise<void>;
  readFile(name: string): Promise<Uint8Array>;
  writeFile(name: string, bytes: Uint8Array): Promise<void>;
}

function sameBytes(left: Uint8Array, right: Uint8Array): boolean {
  if (left.length !== right.length) return false;
  for (let index = 0; index < left.length; index += 1) {
    if (left[index] !== right[index]) return false;
  }
  return true;
}

/**
 * Stage `bytes` (a validated backup) to be swapped in at the next launch.
 * Throws, publishing nothing, if the file cannot be written in full.
 */
export async function stagePendingRestore(files: StagingFiles, bytes: Uint8Array): Promise<void> {
  await files.writeFile(STAGING_FILE, bytes);
  let complete = false;
  try {
    complete = sameBytes(await files.readFile(STAGING_FILE), bytes);
  } finally {
    // An unfinished one is also cleared at the next launch.
    if (!complete) await files.remove(STAGING_FILE).catch(() => {});
  }
  if (!complete) {
    throw new Error('The backup could not be copied into place in full. The disk may be full. Nothing was changed.');
  }
  await files.rename(STAGING_FILE, PENDING_FILE);
}

/** Staging's file operations on the app's data folder (Tauri only). */
export async function appDataStagingFiles(): Promise<StagingFiles> {
  const { appConfigDir, join } = await import('@tauri-apps/api/path');
  const fs = await import('@tauri-apps/plugin-fs');
  const dir = await appConfigDir();
  const at = (name: string) => join(dir, name);
  return {
    remove: async (name) => fs.remove(await at(name)),
    readFile: async (name) => fs.readFile(await at(name)),
    writeFile: async (name, bytes) => fs.writeFile(await at(name), bytes),
    rename: async (from, to) => fs.rename(await at(from), await at(to)),
  };
}
