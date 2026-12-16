import { describe, expect, test } from 'vitest';
import { openAfterStartupRestore, type StartupRestore } from './startup-restore';

/** A stand-in for the native side and the database, recording what was asked of it. */
function startup(options: {
  outcome?: StartupRestore['outcome'];
  keptAs?: string;
  restoredEarlier?: boolean;
  beginFails?: boolean;
  /** Whether each successive open works. */
  opens?: boolean[];
  confirmFails?: boolean;
  rejectFails?: boolean;
  hadPrevious?: boolean;
}) {
  const calls: string[] = [];
  const notices: string[] = [];
  const done: string[] = [];
  const opens = [...(options.opens ?? [true])];
  let openDatabases = 0;
  const steps = {
    begin: async (): Promise<StartupRestore> => {
      calls.push('begin');
      if (options.beginFails) throw new Error('folder unreadable');
      return { outcome: options.outcome ?? 'none', reason: options.outcome === 'abandoned' ? 'disk full' : null, keptAs: options.keptAs ?? null, restoredEarlier: options.restoredEarlier };
    },
    open: async () => {
      calls.push('open');
      if (opens.shift() === false) throw new Error('not a database');
      openDatabases += 1;
      return { close: async () => { calls.push('close'); openDatabases -= 1; } };
    },
    openRestored: async () => {
      calls.push('openRestored');
      if (opens.shift() === false) throw new Error('not a database');
      openDatabases += 1;
      return { close: async () => { calls.push('close'); openDatabases -= 1; } };
    },
    confirm: async () => {
      calls.push('confirm');
      if (options.confirmFails) throw new Error('file busy');
    },
    reject: async () => {
      calls.push('reject');
      if (options.rejectFails) throw new Error('file busy');
      return options.hadPrevious ?? true;
    },
    notify: (message: string) => { notices.push(message); },
    restored: (message: string) => { done.push(message); calls.push('restored'); },
    restoredEarlier: (message: string) => { done.push(message); calls.push('restoredEarlier'); },
  };
  return { steps, calls, notices, done, openDatabases: () => openDatabases };
}

describe('opening the database at startup', () => {
  test('nothing waiting: the database is simply opened', async () => {
    const app = startup({});
    await openAfterStartupRestore(app.steps);
    expect(app.calls).toEqual(['begin', 'open']);
    expect(app.notices).toEqual([]);
  });

  test('when the files cannot be settled, nothing is opened', async () => {
    const app = startup({ beginFails: true });
    await expect(openAfterStartupRestore(app.steps)).rejects.toThrow(/has not opened your data\. Nothing has been deleted\. Close the app and open it again/);
    expect(app.calls).toEqual(['begin']);
  });

  test('a restore that opens is confirmed before the app is used', async () => {
    const app = startup({ outcome: 'applied' });
    await openAfterStartupRestore(app.steps);
    expect(app.calls).toEqual(['begin', 'openRestored', 'confirm', 'restored']);
    expect(app.notices).toEqual([]);
    expect(app.openDatabases()).toBe(1);
  });

  test('data is never replaced without a word: a restore that went through says so', async () => {
    const app = startup({ outcome: 'applied' });
    await openAfterStartupRestore(app.steps);
    // Nothing about a safety copy: one is not always made, and an older version named it differently.
    expect(app.done).toEqual(['Your backup has been restored. The app now shows the data from that backup.']);

    // Not said when it did not go through, or when nothing was restored.
    for (const other of [startup({ outcome: 'applied', confirmFails: true }), startup({ outcome: 'applied', opens: [false, true] }), startup({})]) {
      await openAfterStartupRestore(other.steps).catch(() => {});
      expect(other.done).toEqual([]);
    }
  });

  test('a restore confirmed at a start that stopped before saying so is announced at the next', async () => {
    const app = startup({ outcome: 'none', restoredEarlier: true });
    await openAfterStartupRestore(app.steps);
    expect(app.done).toEqual(['Your backup has been restored. The app now shows the data from that backup.']);
    // Said through the step that leaves a waiting message alone; nothing here records it as read.
    expect(app.calls).toEqual(['begin', 'restoredEarlier', 'open']);

    // Together with whatever else that start found: both are said.
    const both = startup({ outcome: 'expired', keptAs: 'restore-not-applied.db', restoredEarlier: true });
    await openAfterStartupRestore(both.steps);
    expect(both.done).toHaveLength(1);
    expect(both.notices).toHaveLength(1);

    // An ordinary start says nothing and records nothing.
    const ordinary = startup({});
    await openAfterStartupRestore(ordinary.steps);
    expect(ordinary.calls).toEqual(['begin', 'open']);
  });

  test('a second staged file set aside while a restore was settled is named, whatever else happened', async () => {
    const note = "(Another restore that was waiting was not applied. It is kept in the app's data folder as restore-not-applied.db.)";
    const applied = startup({ outcome: 'applied', keptAs: 'restore-not-applied.db' });
    await openAfterStartupRestore(applied.steps);
    expect(applied.done).toEqual([`Your backup has been restored. The app now shows the data from that backup. ${note}`]);

    const rolledBack = startup({ outcome: 'rolledBack', keptAs: 'restore-not-applied.db' });
    await openAfterStartupRestore(rolledBack.steps);
    expect(rolledBack.notices).toEqual([`The backup could not be used, so nothing was restored. Your data is as it was. ${note}`]);

    const nothingElse = startup({ outcome: 'none', keptAs: 'restore-not-applied.db' });
    await openAfterStartupRestore(nothingElse.steps);
    expect(nothingElse.notices).toEqual([`A restore that was waiting was not applied. Your data is as it was. ${note}`]);

    const refused = startup({ outcome: 'applied', opens: [false, true], keptAs: 'restore-not-applied.db' });
    await openAfterStartupRestore(refused.steps);
    expect(refused.notices[0]).toContain(`Your data is as it was. ${note}`);
  });

  test('a restore left unfinished long ago is not applied, and the person is told', async () => {
    const app = startup({ outcome: 'expired', keptAs: 'restore-not-applied-2.db' });
    await openAfterStartupRestore(app.steps);
    expect(app.calls).toEqual(['begin', 'open']);
    expect(app.notices).toEqual([expect.stringMatching(/never finished was found\. It has not been applied.*Your data is as it was\..*kept in the app's data folder as restore-not-applied-2\.db\./)]);
    expect(app.done).toEqual([]);
  });

  test('a restore that cannot be confirmed is not opened for use', async () => {
    const app = startup({ outcome: 'applied', confirmFails: true });
    await expect(openAfterStartupRestore(app.steps)).rejects.toThrow(/could not finish recording that \(file busy\)/);
    // Closed again: nothing can be entered into books a later launch might still replace.
    expect(app.calls).toEqual(['begin', 'openRestored', 'confirm', 'close']);
    expect(app.openDatabases()).toBe(0);
  });

  test('a restore that will not open is rejected, and the previous data opened instead', async () => {
    const app = startup({ outcome: 'applied', opens: [false, true] });
    await openAfterStartupRestore(app.steps);
    expect(app.calls).toEqual(['begin', 'openRestored', 'reject', 'open']);
    expect(app.notices).toEqual(['The backup could not be used (not a database), so nothing was restored. Your data is as it was.']);
  });

  test('on a new install there is no previous data to speak of', async () => {
    const app = startup({ outcome: 'applied', opens: [false, true], hadPrevious: false });
    await openAfterStartupRestore(app.steps);
    expect(app.notices[0]).toMatch(/nothing was restored\. The app is as it was before\.$/);
  });

  test('when the previous data cannot be put back yet, nothing is opened', async () => {
    const app = startup({ outcome: 'applied', opens: [false, true], rejectFails: true });
    await expect(openAfterStartupRestore(app.steps)).rejects.toThrow(/could not be put back yet \(file busy\)\. Nothing has been deleted/);
    expect(app.calls).toEqual(['begin', 'openRestored', 'reject']);
    expect(app.openDatabases()).toBe(0);
  });

  test('a rollback finished by this launch, or a restore that was abandoned, is reported', async () => {
    const rolledBack = startup({ outcome: 'rolledBack' });
    await openAfterStartupRestore(rolledBack.steps);
    expect(rolledBack.calls).toEqual(['begin', 'open']);
    expect(rolledBack.notices).toEqual(['The backup could not be used, so nothing was restored. Your data is as it was.']);

    const recovered = startup({ outcome: 'recovered' });
    await openAfterStartupRestore(recovered.steps);
    expect(recovered.calls).toEqual(['begin', 'open']);
    expect(recovered.notices[0]).toContain('The copy kept from before your last restore has been put back');

    const missing = startup({ outcome: 'missing' });
    await openAfterStartupRestore(missing.steps);
    expect(missing.calls).toEqual(['begin', 'open']);
    expect(missing.notices[0]).toContain('started with empty books');

    const abandoned = startup({ outcome: 'abandoned' });
    await openAfterStartupRestore(abandoned.steps);
    expect(abandoned.calls).toEqual(['begin', 'open']);
    expect(abandoned.notices[0]).toContain('could not be set aside first (disk full)');
  });
});
