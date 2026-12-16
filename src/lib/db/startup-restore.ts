/**
 * Opening the database at startup when a restore may be waiting. The file
 * swap is done natively before anything is opened (src-tauri/src/restore.rs);
 * this decides what follows from its outcome.
 *
 * The previous database is kept until the restored one has opened, upgraded
 * and passed its check. If it does not, the previous database is put back and
 * opened instead.
 *
 * Whenever the files are left in a state this launch could not settle, this
 * throws WITHOUT leaving a database open: opening one would create a new,
 * empty database where the real one belongs, or let work be entered into
 * books that the next launch may still replace.
 */

/** What the native side found and did at startup. */
export interface StartupRestore {
  outcome: 'none' | 'applied' | 'rolledBack' | 'abandoned' | 'recovered' | 'missing' | 'expired';
  /** Why the restore was abandoned. */
  reason: string | null;
  /** The file, in the app's data folder, that a restore left unfinished long ago was set aside as. */
  keptAs?: string | null;
  /** A restore was confirmed at an earlier start that stopped before it could say so. */
  restoredEarlier?: boolean;
}

export interface StartupRestoreSteps<Database extends { close(): Promise<void> }> {
  /** Apply a staged restore or pick up an unfinished one. Before any open. */
  begin(): Promise<StartupRestore>;
  /** Open the live database, upgrade it and check it. Throws, leaving it closed, if it cannot be used. */
  open(): Promise<Database>;
  /**
   * The same for a backup that has just been swapped in, first making sure it
   * is one of the app's databases at all: an empty or cut-short file would
   * otherwise open as new, empty books and be confirmed as the restore.
   */
  openRestored(): Promise<Database>;
  /** Make the restore permanent. */
  confirm(): Promise<void>;
  /** Put the previous data back. Resolves to whether there was any. */
  reject(): Promise<boolean>;
  /** Tell the person, once the app is open, that a restore did not happen. */
  notify(message: string): void;
  /** Tell the person, once the app is open, that their data is now what the backup held. */
  restored(message: string): void;
  /**
   * The same, for a restore confirmed at an earlier start, unless a message
   * about it is already waiting to be read. (The native side goes on saying
   * that a restore is unannounced until the person has dismissed the message.)
   */
  restoredEarlier(message: string): void;
}

const RESTORED = 'Your backup has been restored. The app now shows the data from that backup.';

const reasonOf = (error: unknown): string => (error instanceof Error ? error.message : String(error));

export async function openAfterStartupRestore<Database extends { close(): Promise<void> }>(
  steps: StartupRestoreSteps<Database>,
): Promise<Database> {
  let restore: StartupRestore;
  try {
    restore = await steps.begin();
  } catch (error) {
    throw new Error(
      `The app could not check whether a restore is waiting (${reasonOf(error)}), so it has not opened your data. `
      + 'Nothing has been deleted. Close the app and open it again.',
    );
  }
  // Data is never replaced without a word. A restore is confirmed natively a moment before this
  // code can say so, and the message is only known to have been read once it is dismissed: until
  // then every start is told of it, and says it unless it is already waiting to be read.
  if (restore.restoredEarlier) steps.restoredEarlier(RESTORED);
  // A second staged file found beside a restore that still had to be settled: set aside, never applied.
  const alsoSetAside = restore.keptAs && restore.outcome !== 'expired' && restore.outcome !== 'recovered'
    ? ` (Another restore that was waiting was not applied. It is kept in the app's data folder as ${restore.keptAs}.)`
    : '';
  if (restore.outcome === 'rolledBack') {
    steps.notify(`The backup could not be used, so nothing was restored. Your data is as it was.${alsoSetAside}`);
  } else if (restore.outcome === 'none' && alsoSetAside) {
    steps.notify(`A restore that was waiting was not applied. Your data is as it was.${alsoSetAside}`);
  } else if (restore.outcome === 'abandoned') {
    steps.notify(
      `Nothing was restored, because your current data could not be set aside first (${restore.reason ?? 'unknown'}). `
      + 'Your data is as it was.',
    );
  }
  if (restore.outcome === 'recovered') {
    steps.notify(
      'The app\'s data file was missing. The copy kept from before your last restore has been put back; '
      + 'anything entered since that restore is not in it. If you have a newer backup, restore it from Settings → Backups.'
      + (restore.keptAs
        ? ` (A restore that was started earlier and never finished was also found. It was not applied; it is kept in the app's data folder as ${restore.keptAs}.)`
        : ''),
    );
  }
  if (restore.outcome === 'missing') {
    steps.notify(
      'The app\'s data files were missing from its folder, so it has started with empty books. '
      + `Restore your most recent backup from Settings → Backups.${alsoSetAside}`,
    );
  }
  if (restore.outcome === 'expired') {
    steps.notify(
      'A restore that was started earlier and never finished was found. It has not been applied, '
      + 'because it would have replaced the data you have now with that older backup. Your data is as it was. '
      + 'To restore a backup, use Settings → Backups.'
      + (restore.keptAs ? ` (The unfinished one is kept in the app's data folder as ${restore.keptAs}.)` : ''),
    );
  }
  if (restore.outcome !== 'applied') return steps.open();

  let db: Database;
  try {
    db = await steps.openRestored();
  } catch (error) {
    let hadPrevious: boolean;
    try {
      hadPrevious = await steps.reject();
    } catch (rollbackError) {
      throw new Error(
        `The backup could not be opened (${reasonOf(error)}), and your previous data could not be put back yet `
        + `(${reasonOf(rollbackError)}). Nothing has been deleted. Close the app and open it again.`,
      );
    }
    steps.notify(
      `The backup could not be used (${reasonOf(error)}), so nothing was restored. `
      + (hadPrevious ? 'Your data is as it was.' : 'The app is as it was before.') + alsoSetAside,
    );
    return steps.open();
  }
  try {
    await steps.confirm();
  } catch (error) {
    // Until the restore is recorded as complete, a later launch may still undo
    // it, so nothing may be entered into these books yet.
    await db.close().catch(() => {});
    throw new Error(
      `Your backup was restored, but the app could not finish recording that (${reasonOf(error)}). `
      + 'Close the app and open it again.',
    );
  }
  // Said every time, so that data is never replaced without a word: a restore is
  // asked for on purpose, but the restart that applies it can come later than expected.
  steps.restored(`${RESTORED}${alsoSetAside}`);
  return db;
}
