import { describe, expect, test } from 'vitest';
import {
  ASIDE_FILE,
  CANDIDATE_FILE,
  LIVE_FILE,
  PENDING_FILE,
  STAGING_FILE,
  UNCONFIRMED_FILE,
  applyPendingRestore,
  cancelPendingRestore,
  stagePendingRestore,
  type SwapFiles,
} from './restore-swap';

const text = (value: string) => new TextEncoder().encode(value);
const OLD = 'old books';
const OLD_WAL = 'old books, latest changes';
const NEW = 'restored backup';

class Stop extends Error {}

/**
 * The app's data folder in memory. `failAt` makes the Nth file operation throw
 * before it does anything, as a crash or a full disk would; `shortWrite` makes
 * a write store only part of the file without reporting an error.
 */
function folder(initial: Record<string, string>) {
  const stored = new Map(Object.entries(initial));
  let operations = 0;
  let failAt = 0;
  let shortWrite = false;
  const step = () => {
    operations += 1;
    if (operations === failAt) throw new Stop(`stopped at file operation ${operations}`);
  };
  const files: SwapFiles = {
    exists: async (name) => stored.has(name),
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
      if (value === undefined) throw new Error(`no such file: ${name}`);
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
    stored,
    snapshot: () => Object.fromEntries([...stored.entries()].sort()),
    failAt: (operation: number) => { operations = 0; failAt = operation; },
    neverFail: () => { failAt = 0; },
    shortWrites: () => { shortWrite = true; },
    operations: () => operations,
  };
}

const live = { [LIVE_FILE]: OLD, [`${LIVE_FILE}-wal`]: OLD_WAL };

describe('staging a restore', () => {
  test('publishes the backup as pending only once it is written in full', async () => {
    const data = folder(live);
    await stagePendingRestore(data.files, text(NEW));
    expect(data.snapshot()).toEqual({ ...live, [PENDING_FILE]: NEW });
  });

  test('a short write is never taken for a backup that is ready', async () => {
    const data = folder(live);
    data.shortWrites();
    await expect(stagePendingRestore(data.files, text(NEW))).rejects.toThrow(/could not be copied into place in full/);
    expect(data.snapshot()).toEqual(live);
    // Nothing is armed, so the next launch leaves the books alone.
    expect(await applyPendingRestore(data.files)).toBeNull();
    expect(data.snapshot()).toEqual(live);
  });

  test('a write that fails outright leaves nothing armed either', async () => {
    const data = folder(live);
    data.failAt(1);
    await expect(stagePendingRestore(data.files, text(NEW))).rejects.toThrow(Stop);
    data.neverFail();
    expect(await applyPendingRestore(data.files)).toBeNull();
    expect(data.snapshot()).toEqual(live);
  });

  test('a staged restore can be withdrawn', async () => {
    const data = folder(live);
    await stagePendingRestore(data.files, text(NEW));
    await cancelPendingRestore(data.files);
    expect(data.snapshot()).toEqual(live);
  });
});

describe('applying a staged restore at startup', () => {
  test('nothing staged: nothing happens', async () => {
    const data = folder(live);
    expect(await applyPendingRestore(data.files)).toBeNull();
    expect(data.snapshot()).toEqual(live);
  });

  test('swaps the backup in, keeping the old database until the new one is confirmed', async () => {
    const data = folder({ ...live, [PENDING_FILE]: NEW, [CANDIDATE_FILE]: 'left from the check' });
    const applied = await applyPendingRestore(data.files);
    expect(data.snapshot()).toEqual({
      [LIVE_FILE]: NEW,
      [ASIDE_FILE]: OLD,
      [`${ASIDE_FILE}-wal`]: OLD_WAL,
      [UNCONFIRMED_FILE]: '',
    });
    await applied?.commit();
    expect(data.snapshot()).toEqual({ [LIVE_FILE]: NEW });
  });

  test('puts the old database back, with its latest changes, when the new one cannot be used', async () => {
    const data = folder({ ...live, [PENDING_FILE]: NEW });
    const applied = await applyPendingRestore(data.files);
    // Opening the restored file left SQLite's side files behind.
    data.stored.set(`${LIVE_FILE}-wal`, 'restored wal');
    data.stored.set(`${LIVE_FILE}-shm`, 'restored shm');
    await applied?.rollback();
    expect(data.snapshot()).toEqual(live);
  });

  test('works on a new install that has no database yet', async () => {
    const data = folder({ [PENDING_FILE]: NEW });
    const applied = await applyPendingRestore(data.files);
    await applied?.commit();
    expect(data.snapshot()).toEqual({ [LIVE_FILE]: NEW });
  });

  test('a swap that was never confirmed is checked again at the next launch', async () => {
    const data = folder({ ...live, [PENDING_FILE]: NEW });
    await applyPendingRestore(data.files); // the app stopped before opening the database
    const again = await applyPendingRestore(data.files);
    expect(again).not.toBeNull();
    await again?.rollback();
    expect(data.snapshot()).toEqual(live);
  });

  test('a confirmed restore is never undone, even when clearing the old database away did not finish', async () => {
    const data = folder({ ...live, [PENDING_FILE]: NEW });
    const applied = await applyPendingRestore(data.files);
    data.failAt(2); // confirmed (operation 1), then the first removal of the old database fails
    await expect(applied?.commit()).rejects.toThrow(Stop);
    data.neverFail();
    // The person carries on working in the restored database.
    data.stored.set(LIVE_FILE, `${NEW}, plus records entered since`);

    // A later launch has nothing to check and nothing it could roll back.
    expect(await applyPendingRestore(data.files)).toBeNull();
    expect(data.snapshot()).toEqual({ [LIVE_FILE]: `${NEW}, plus records entered since` });
  });

  test('a swap that stopped before the latest changes of the old database were moved keeps them with it', async () => {
    const data = folder({ ...live, [PENDING_FILE]: NEW });
    data.failAt(3); // marker written, main file moved aside, then stopped before its -wal
    await expect(applyPendingRestore(data.files)).rejects.toThrow(Stop);
    data.neverFail();
    data.stored.delete(PENDING_FILE); // and the staged backup is gone by the next launch

    expect(await applyPendingRestore(data.files)).toBeNull();
    expect(data.snapshot()).toEqual(live);
  });

  test('a leftover from an earlier finished restore does not get in the way of a new one', async () => {
    const data = folder({ [LIVE_FILE]: OLD, [ASIDE_FILE]: 'older still', [PENDING_FILE]: NEW });
    const applied = await applyPendingRestore(data.files);
    await applied?.rollback();
    expect(data.snapshot()).toEqual({ [LIVE_FILE]: OLD });
  });
});

describe('stopping at any point never leaves half a database', () => {
  /** The books are whole: the old database with its latest changes, or the restored one alone. */
  function expectWholeBooks(snapshot: Record<string, string>, label: string): void {
    const whole = snapshot[LIVE_FILE] === NEW
      ? snapshot[`${LIVE_FILE}-wal`] === undefined
      : snapshot[LIVE_FILE] === OLD && snapshot[`${LIVE_FILE}-wal`] === OLD_WAL;
    expect(whole, `${label}: ${JSON.stringify(snapshot)}`).toBe(true);
    expect(Object.keys(snapshot).filter((name) => name !== LIVE_FILE && name !== `${LIVE_FILE}-wal`), label)
      .toEqual([]);
  }

  test('during the swap, whether the new database is then kept or rejected', async () => {
    for (const outcome of ['commit', 'rollback'] as const) {
      for (let stopAt = 1; stopAt <= 14; stopAt += 1) {
        const data = folder({ ...live, [PENDING_FILE]: NEW });
        data.failAt(stopAt);
        await applyPendingRestore(data.files).catch(() => null);
        // Next launch: nothing fails this time.
        data.neverFail();
        const applied = await applyPendingRestore(data.files);
        if (applied) await applied[outcome]();
        // And a launch after that changes nothing.
        expect(await applyPendingRestore(data.files)).toBeNull();
        expectWholeBooks(data.snapshot(), `stopped at ${stopAt}, then ${outcome}`);
      }
    }
  });

  test('during the rollback or the clean-up after the swap', async () => {
    for (const outcome of ['commit', 'rollback'] as const) {
      for (let stopAt = 1; stopAt <= 8; stopAt += 1) {
        const data = folder({ ...live, [PENDING_FILE]: NEW });
        const applied = await applyPendingRestore(data.files);
        data.failAt(stopAt);
        await applied?.[outcome]().catch(() => null);
        data.neverFail();
        // Next launch finishes the job. An unconfirmed swap is checked again; here the check agrees with `outcome`.
        const again = await applyPendingRestore(data.files);
        if (again) await again[outcome]();
        expect(await applyPendingRestore(data.files)).toBeNull();
        expectWholeBooks(data.snapshot(), `${outcome} stopped at ${stopAt}`);
      }
    }
  });

  test('a clean-up that stopped, followed by a launch where the database will not open', async () => {
    for (let stopAt = 1; stopAt <= 8; stopAt += 1) {
      const data = folder({ ...live, [PENDING_FILE]: NEW });
      const applied = await applyPendingRestore(data.files);
      data.failAt(stopAt);
      const confirmed = await applied?.commit().then(() => true, () => stopAt > 1);
      data.neverFail();
      const again = await applyPendingRestore(data.files);
      // Only a restore that was never confirmed is offered for rolling back.
      expect(again === null, `commit stopped at ${stopAt}`).toBe(confirmed);
      if (again) await again.rollback();
      expect(await applyPendingRestore(data.files)).toBeNull();
      expectWholeBooks(data.snapshot(), `commit stopped at ${stopAt}, then rollback`);
      expect(data.snapshot()[LIVE_FILE], `commit stopped at ${stopAt}`).toBe(confirmed ? NEW : OLD);
    }
  });

  test('the loops above do reach every file operation', async () => {
    const data = folder({ ...live, [PENDING_FILE]: NEW });
    const applied = await applyPendingRestore(data.files);
    expect(data.operations()).toBeLessThan(14);
    const before = data.operations();
    await applied?.rollback();
    expect(data.operations() - before).toBeLessThan(8);
  });
});
