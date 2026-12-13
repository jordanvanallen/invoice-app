import { describe, expect, test } from 'vitest';
import { PENDING_FILE, STAGING_FILE, stagePendingRestore, type StagingFiles } from './restore-swap';

const text = (value: string) => new TextEncoder().encode(value);
const NEW = 'restored backup';

class Stop extends Error {}

/**
 * The app's data folder in memory. `failAt` makes the Nth changing operation
 * throw before it does anything; `shortWrite` makes a write store only part of
 * the file without reporting an error.
 */
function folder(initial: Record<string, string>) {
  const stored = new Map(Object.entries(initial));
  let operations = 0;
  let failAt = 0;
  let shortWrite = false;
  let unreadable = false;
  const step = () => {
    operations += 1;
    if (operations === failAt) throw new Stop(`stopped at file operation ${operations}`);
  };
  const files: StagingFiles = {
    rename: async (from, to) => {
      step();
      const value = stored.get(from);
      if (value === undefined) throw new Error(`no such file: ${from}`);
      stored.delete(from);
      stored.set(to, value);
    },
    remove: async (name) => {
      step();
      if (!stored.delete(name)) throw new Error(`no such file: ${name}`);
    },
    readFile: async (name) => {
      const value = stored.get(name);
      if (value === undefined || unreadable) throw new Error(`cannot read: ${name}`);
      return text(value);
    },
    writeFile: async (name, bytes) => {
      step();
      const value = new TextDecoder().decode(bytes);
      stored.set(name, shortWrite ? value.slice(0, 4) : value);
    },
  };
  return {
    files,
    snapshot: () => Object.fromEntries([...stored.entries()].sort()),
    failAt: (operation: number) => { failAt = operation; },
    shortWrites: () => { shortWrite = true; },
    unreadable: () => { unreadable = true; },
  };
}

const live = { 'invoice.db': 'old books' };

describe('staging a restore', () => {
  test('publishes the backup as pending once it is written in full', async () => {
    const data = folder(live);
    await stagePendingRestore(data.files, text(NEW));
    expect(data.snapshot()).toEqual({ ...live, [PENDING_FILE]: NEW });
  });

  test('replaces a backup staged earlier that was never applied', async () => {
    const data = folder({ ...live, [PENDING_FILE]: 'an earlier choice', [STAGING_FILE]: 'half of something' });
    await stagePendingRestore(data.files, text(NEW));
    expect(data.snapshot()).toEqual({ ...live, [PENDING_FILE]: NEW });
  });

  test('a short write is never taken for a backup that is ready', async () => {
    const data = folder(live);
    data.shortWrites();
    await expect(stagePendingRestore(data.files, text(NEW))).rejects.toThrow(/could not be copied into place in full/);
    expect(data.snapshot()).toEqual(live);
  });

  test('a copy that cannot be read back is not published', async () => {
    const data = folder(live);
    data.unreadable();
    await expect(stagePendingRestore(data.files, text(NEW))).rejects.toThrow(/cannot read/);
    expect(data.snapshot()).toEqual(live);
  });

  test('stopping at any point publishes nothing or the whole backup', async () => {
    for (let stopAt = 1; stopAt <= 2; stopAt += 1) {
      const data = folder(live);
      data.failAt(stopAt);
      await expect(stagePendingRestore(data.files, text(NEW))).rejects.toThrow(Stop);
      expect(data.snapshot()[PENDING_FILE], `stopped at ${stopAt}`).toBeUndefined();
    }
  });
});
