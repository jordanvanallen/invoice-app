//! Swapping a restored backup in at startup, before the database is opened.
//!
//! The restore screen stages a checked backup as `restore-pending.db` and
//! restarts the app. This module then replaces the live database with it:
//!
//! 1. The current database is opened once more, natively, so that SQLite
//!    itself settles whatever its `-wal` or `-journal` still holds, and a
//!    complete single-file copy of it is written to `invoice-replaced.db`.
//! 2. `restore-state` records that a restore is unconfirmed.
//! 3. The pending file is renamed over `invoice.db`. That one rename is the
//!    whole swap: before it the old books are there, whole; after it the
//!    restored ones are.
//!
//! The caller then opens and upgrades the restored database and either
//! confirms the restore (the state file goes, then the old copy) or rejects
//! it (the state file says "rolling back", then the old copy is renamed back
//! over `invoice.db`).
//!
//! Rules this keeps to, because each one was once a way to lose data:
//!
//! - A database's side files (`-wal`, `-shm`, `-journal`) never end up beside
//!   another database's main file. They are cleared only after SQLite has
//!   closed the database cleanly, or when that database is being discarded.
//! - "Is this file there?" is answered by the operating system, and an answer
//!   of "could not tell" stops the startup instead of counting as "no".
//! - Only the state file permits a rollback. Once a restore is confirmed, no
//!   later launch can undo it.
//! - While the state file says "rolling back", the database is not opened.
//! - One of these commands runs at a time (`RestoreLock`): a reloaded page
//!   asks for the startup step again while the first may still be running.

use serde::Serialize;
use sqlx::sqlite::SqliteConnectOptions;
use sqlx::{ConnectOptions, Connection, Row};
use std::fs;
use std::io::{self, Write};
use std::path::{Path, PathBuf};
use std::time::{Duration, SystemTime};
use tauri::{AppHandle, Manager, Runtime, State};
use tauri_plugin_sql::{DbInstances, DbPool};

const LIVE: &str = "invoice.db";
/// The name the webview knows the live database by.
const LIVE_DB: &str = "sqlite:invoice.db";
const PENDING: &str = "restore-pending.db";
const STAGING: &str = "restore-staging.db";
const CANDIDATE: &str = "restore-candidate.db";
const ASIDE: &str = "invoice-replaced.db";
const ASIDE_PARTIAL: &str = "invoice-replaced.partial.db";
const STATE: &str = "restore-state";
/// Written before the swap, holding the "rolling back" state: rejecting the
/// backup then only has to rename it over the state file, which works even
/// when the disk has no room left to write anything.
const ROLLBACK_READY: &str = "restore-rollback-ready";
/// What SQLite keeps beside a database's main file.
const SIDES: [&str; 3] = ["-wal", "-shm", "-journal"];
/// Where side files go when their main file has vanished: they may hold the
/// newest records, and are of use again if the main file is ever found.
const ORPHANED: &str = "invoice-orphaned.db";
/// There from the moment a restore is confirmed (the state file is renamed to
/// this) until the app has told the person about it. If the app stops in
/// between, the next start still says that the data was replaced: that is
/// never left unsaid. A restore that is rejected never has one, and leaves
/// alone the one an earlier restore may still have.
const UNANNOUNCED: &str = "restore-unannounced";
/// A staged backup that was not applied because it had waited too long (see
/// `STAGED_FOR_AT_MOST`). A later one is kept as `restore-not-applied-2.db`,
/// and so on: none is ever written over.
const NOT_APPLIED: &str = "restore-not-applied";
/// How long a staged backup stays good. The restore screen restarts the app
/// the moment it has staged one, so the swap follows within seconds. A staged
/// file older than this was left behind by a restore that never finished (the
/// app did not restart, or an older version of it gave up part-way), possibly
/// long ago: applying it now would quietly replace everything entered since
/// with that old backup. It is set aside instead, and the person is told.
const STAGED_FOR_AT_MOST: Duration = Duration::from_secs(60 * 60);
/// A staged file dated further ahead of the clock than this has an age nobody
/// can know (the clock was changed since), so it is not applied either.
const CLOCK_SLACK: Duration = Duration::from_secs(5 * 60);

/// Whether a staged backup last written at `written` is too old, at `now`, to
/// be applied over books that are there.
fn waited_too_long(written: SystemTime, now: SystemTime) -> bool {
    match now.duration_since(written) {
        Ok(waited) => waited > STAGED_FOR_AT_MOST,
        Err(ahead) => ahead.duration() > CLOCK_SLACK,
    }
}

/// What tells one staged backup from another: its size and when it was written.
#[derive(Clone, Copy, Debug, PartialEq)]
struct Stamp {
    bytes: u64,
    written: SystemTime,
}

impl Stamp {
    /// As written into the state file: the size, and the time in nanoseconds.
    fn mark(self) -> (u64, u128) {
        let nanos = self
            .written
            .duration_since(SystemTime::UNIX_EPOCH)
            .map_or(0, |since| since.as_nanos());
        (self.bytes, nanos)
    }
}

/// The file operations the swap needs. Tests substitute one that stops part-way.
trait Files: Sync {
    /// Whether something is at `path`. An error means "could not tell".
    fn exists(&self, path: &Path) -> io::Result<bool>;
    /// Remove the file at `path`. It not being there is success.
    fn remove(&self, path: &Path) -> io::Result<()>;
    /// Move `from` to `to`, replacing whatever is at `to`.
    fn rename(&self, from: &Path, to: &Path) -> io::Result<()>;
    /// Replace `path` with `contents`, all or nothing.
    fn write(&self, path: &Path, contents: &str) -> io::Result<()>;
    /// The text at `path`, or `None` when nothing is there.
    fn read(&self, path: &Path) -> io::Result<Option<String>>;
    /// The size of the file at `path` and when it was last written, or `None`
    /// when nothing is there.
    fn stamp(&self, path: &Path) -> io::Result<Option<Stamp>>;
    /// The time now, by the clock that stamps the files.
    fn now(&self) -> SystemTime {
        SystemTime::now()
    }
}

/// The real disk. A removal or rename that fails is tried again for a few
/// seconds: just after a restart on Windows the previous instance may not have
/// let go of the database yet, and a scanner can hold a file for a moment.
struct Disk {
    attempts: u32,
}

impl Disk {
    const PATIENT: Disk = Disk { attempts: 24 };

    fn persistently(&self, operation: impl Fn() -> io::Result<()>) -> io::Result<()> {
        let mut attempt = 1;
        loop {
            match operation() {
                Ok(()) => return Ok(()),
                Err(error) if attempt >= self.attempts => return Err(error),
                Err(_) => {
                    attempt += 1;
                    std::thread::sleep(Duration::from_millis(250));
                }
            }
        }
    }
}

impl Files for Disk {
    fn exists(&self, path: &Path) -> io::Result<bool> {
        match fs::symlink_metadata(path) {
            Ok(_) => Ok(true),
            Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(false),
            Err(error) => Err(error),
        }
    }

    fn remove(&self, path: &Path) -> io::Result<()> {
        self.persistently(|| match fs::remove_file(path) {
            Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(()),
            other => other,
        })
    }

    fn rename(&self, from: &Path, to: &Path) -> io::Result<()> {
        self.persistently(|| fs::rename(from, to))
    }

    fn write(&self, path: &Path, contents: &str) -> io::Result<()> {
        let mut partial = path.as_os_str().to_owned();
        partial.push(".partial");
        let partial = PathBuf::from(partial);
        let mut file = fs::File::create(&partial)?;
        file.write_all(contents.as_bytes())?;
        file.sync_all()?;
        drop(file);
        self.rename(&partial, path)
    }

    fn read(&self, path: &Path) -> io::Result<Option<String>> {
        match fs::read_to_string(path) {
            Ok(text) => Ok(Some(text)),
            Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(None),
            Err(error) => Err(error),
        }
    }

    fn stamp(&self, path: &Path) -> io::Result<Option<Stamp>> {
        let read = fs::metadata(path).and_then(|file| {
            Ok(Stamp {
                bytes: file.len(),
                written: file.modified()?,
            })
        });
        match read {
            Ok(stamp) => Ok(Some(stamp)),
            Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(None),
            Err(error) => Err(error),
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq)]
enum Phase {
    /// The backup is being, or has been, swapped in and not yet opened successfully.
    Unconfirmed,
    /// The backup was rejected and the previous database is being put back.
    RollingBack,
}

/// The contents of the state file.
#[derive(Clone, Copy, Debug, PartialEq)]
struct RestoreState {
    phase: Phase,
    /// Whether there was a database before the restore (false on a new install).
    had_previous: bool,
}

impl RestoreState {
    fn text(self) -> &'static str {
        match (self.phase, self.had_previous) {
            (Phase::Unconfirmed, true) => "unconfirmed previous",
            (Phase::Unconfirmed, false) => "unconfirmed fresh",
            (Phase::RollingBack, true) => "rolling-back previous",
            (Phase::RollingBack, false) => "rolling-back fresh",
        }
    }

    fn parse(text: &str) -> Option<Self> {
        let state = |phase, had_previous| {
            Some(RestoreState {
                phase,
                had_previous,
            })
        };
        let words: Vec<&str> = text.split_whitespace().collect();
        // After the two words, nothing, or the mark of the staged file (see `staged_mark`).
        match words.len() {
            2 => {}
            4 if staged_mark(text).is_some() => {}
            _ => return None,
        }
        match (words[0], words[1]) {
            ("unconfirmed", "previous") => state(Phase::Unconfirmed, true),
            ("unconfirmed", "fresh") => state(Phase::Unconfirmed, false),
            ("rolling-back", "previous") => state(Phase::RollingBack, true),
            ("rolling-back", "fresh") => state(Phase::RollingBack, false),
            _ => None,
        }
    }
}

/// Which staged file a state file was written for: the `Stamp::mark` that
/// follows its two words. `None` when it does not say, as a state file
/// written by version 0.5.0 or 0.5.1 does not.
fn staged_mark(text: &str) -> Option<(u64, u128)> {
    let mut words = text.split_whitespace().skip(2);
    let bytes = words.next()?.parse().ok()?;
    let nanos = words.next()?.parse().ok()?;
    Some((bytes, nanos))
}

/// What startup found and did.
#[derive(Debug, PartialEq)]
enum Outcome {
    /// No restore was waiting.
    None,
    /// The backup is in place. The caller must confirm or reject it.
    Applied,
    /// An earlier launch rejected the backup; putting the old data back is now finished.
    RolledBack,
    /// The backup was not applied, for the reason given. The data is untouched.
    Abandoned(String),
    /// The database file was gone, and the copy an earlier restore had set
    /// aside was put in its place. With the name a stale staged backup was
    /// set aside under, if there was one as well.
    Recovered(Option<String>),
    /// A restore was under way and neither the restored database nor the copy
    /// of the previous one is there any more. The app will start empty.
    Missing,
    /// A backup staged long ago was found and set aside under the name given,
    /// not applied. The data is untouched.
    Expired(String),
}

fn failed(action: &str, error: impl std::fmt::Display) -> String {
    format!("{action}: {error}")
}

fn with_suffix(path: &Path, suffix: &str) -> PathBuf {
    let mut name = path.as_os_str().to_owned();
    name.push(suffix);
    PathBuf::from(name)
}

fn read_state(files: &impl Files, dir: &Path) -> Result<Option<RestoreState>, String> {
    Ok(read_state_and_mark(files, dir)?.map(|(state, _)| state))
}

/// The state, and the mark of the staged file it was written for, if it says.
#[allow(clippy::type_complexity)]
fn read_state_and_mark(
    files: &impl Files,
    dir: &Path,
) -> Result<Option<(RestoreState, Option<(u64, u128)>)>, String> {
    let Some(text) = files
        .read(&dir.join(STATE))
        .map_err(|error| failed("Could not read the restore's progress", error))?
    else {
        return Ok(None);
    };
    RestoreState::parse(&text)
        .map(|state| Some((state, staged_mark(&text))))
        .ok_or_else(|| "The restore's progress file could not be understood.".to_string())
}

fn write_state(files: &impl Files, dir: &Path, state: RestoreState) -> Result<(), String> {
    files
        .write(&dir.join(STATE), state.text())
        .map_err(|error| failed("Could not record the restore's progress", error))
}

/// Remove the side files of the database at `main`.
fn remove_side_files(files: &impl Files, main: &Path) -> Result<(), String> {
    for side in SIDES {
        files
            .remove(&with_suffix(main, side))
            .map_err(|error| failed("Could not clear a leftover database file", error))?;
    }
    Ok(())
}

/// Move the side files of a database whose main file is missing out of the
/// way, intact, so that they are neither lost nor applied to another database.
fn set_orphaned_side_files_aside(files: &impl Files, dir: &Path) -> Result<(), String> {
    let live = dir.join(LIVE);
    let orphaned = dir.join(ORPHANED);
    for side in SIDES {
        let from = with_suffix(&live, side);
        let there = files
            .exists(&from)
            .map_err(|error| failed("Could not check the data folder", error))?;
        if there {
            files
                .rename(&from, &with_suffix(&orphaned, side))
                .map_err(|error| failed("Could not set a leftover database file aside", error))?;
        }
    }
    Ok(())
}

/// Open the database at `live` so that SQLite recovers anything its side files
/// hold, write a complete copy of it to `copy`, and close it cleanly, after
/// which the main file is whole on its own.
async fn copy_and_settle(live: &Path, copy: &Path) -> Result<(), String> {
    let copy_text = copy
        .to_str()
        .ok_or_else(|| "The data folder's path cannot be used.".to_string())?;
    let mut connection = SqliteConnectOptions::new()
        .filename(live)
        .create_if_missing(false)
        .connect()
        .await
        .map_err(|error| error.to_string())?;
    let result = async {
        sqlx::query("VACUUM INTO ?")
            .bind(copy_text)
            .execute(&mut connection)
            .await
            .map_err(|error| error.to_string())?;
        // In WAL mode, move everything into the main file. (Outside WAL mode
        // this reports nothing to do.)
        let checkpoint = sqlx::query("PRAGMA wal_checkpoint(TRUNCATE)")
            .fetch_one(&mut connection)
            .await
            .map_err(|error| error.to_string())?;
        let busy: i64 = checkpoint.get(0);
        if busy != 0 {
            return Err("The database is in use by another program.".to_string());
        }
        Ok(())
    }
    .await;
    let closed = connection.close().await.map_err(|error| error.to_string());
    result.and(closed)
}

/// Put the previous database back (or, on a new install, remove the rejected
/// one). Every step can be repeated, so a launch that finds the state file
/// saying "rolling back" simply runs this again.
fn finish_rollback(files: &impl Files, dir: &Path, had_previous: bool) -> Result<(), String> {
    let live = dir.join(LIVE);
    // These belong to the rejected database.
    remove_side_files(files, &live)?;
    if had_previous {
        let aside = dir.join(ASIDE);
        let waiting = files
            .exists(&aside)
            .map_err(|error| failed("Could not check for your previous data", error))?;
        // Not there means an earlier attempt already moved it back.
        if waiting {
            files
                .rename(&aside, &live)
                .map_err(|error| failed("Could not put your previous data back", error))?;
        }
    } else {
        files
            .remove(&live)
            .map_err(|error| failed("Could not remove the backup that could not be used", error))?;
    }
    files
        .remove(&dir.join(STATE))
        .map_err(|error| failed("Could not finish putting your previous data back", error))?;
    let _ = files.remove(&dir.join(ROLLBACK_READY));
    Ok(())
}

/// Record that the backup is being rejected, before anything is touched, so
/// that a launch which finds the job half done finishes it instead of trying
/// the rejected backup again.
fn record_rollback(files: &impl Files, dir: &Path, had_previous: bool) -> Result<(), String> {
    let state = RestoreState {
        phase: Phase::RollingBack,
        had_previous,
    };
    // The file made ready for this needs no room on the disk.
    let ready = dir.join(ROLLBACK_READY);
    let prepared = files.read(&ready).ok().flatten();
    if prepared.as_deref().and_then(RestoreState::parse) == Some(state)
        && files.rename(&ready, &dir.join(STATE)).is_ok()
    {
        return Ok(());
    }
    write_state(files, dir, state)
}

/// Whether the database at `main` holds nothing at all: it is not there, or it
/// is an empty file with no side files that could hold its contents. (Version
/// 0.4.2 applied a restore by writing over the live file, which empties it
/// first: stopped at that moment, it leaves an empty file beside the complete
/// staged backup. Those are not books to protect from that backup.)
fn nothing_in(files: &impl Files, main: &Path) -> io::Result<bool> {
    match files.stamp(main)? {
        None => Ok(true),
        Some(stamp) if stamp.bytes > 0 => Ok(false),
        Some(_) => {
            for side in SIDES {
                if files.exists(&with_suffix(main, side))? {
                    return Ok(false);
                }
            }
            Ok(true)
        }
    }
}

/// The first name, of `restore-not-applied.db`, `restore-not-applied-2.db` and
/// so on, that nothing in `dir` has yet.
fn free_not_applied_name(files: &impl Files, dir: &Path) -> Result<String, String> {
    for number in 1..=999 {
        let name = match number {
            1 => format!("{NOT_APPLIED}.db"),
            _ => format!("{NOT_APPLIED}-{number}.db"),
        };
        let taken = files
            .exists(&dir.join(&name))
            .map_err(|error| failed("Could not check the data folder", error))?;
        if !taken {
            return Ok(name);
        }
    }
    Err("Too many unfinished restores have been set aside in the data folder.".to_string())
}

/// Run at startup, before the database is opened. `copy_attempts` is how many
/// times to try copying the current database before giving the restore up.
#[cfg(test)]
async fn begin(files: &impl Files, dir: &Path, copy_attempts: u32) -> Result<Outcome, String> {
    begin_reporting(files, dir, copy_attempts, &mut None).await
}

/// `begin`, which also gives, in `set_aside`, the name of a staged file it
/// moved out of the way because another restore had to be settled first.
async fn begin_reporting(
    files: &impl Files,
    dir: &Path,
    copy_attempts: u32,
    set_aside: &mut Option<String>,
) -> Result<Outcome, String> {
    let uncertain = |error: io::Error| failed("Could not check the data folder", error);
    if !files.exists(dir).map_err(uncertain)? {
        return Ok(Outcome::None); // a first run: the folder is made when the database is
    }
    let (state, written_for) = match read_state_and_mark(files, dir)? {
        Some((state, mark)) => (Some(state), mark),
        None => (None, None),
    };
    let pending = dir.join(PENDING);
    let live = dir.join(LIVE);
    let aside = dir.join(ASIDE);
    let staged_file = files.stamp(&pending).map_err(uncertain)?;
    let mut staged = staged_file.is_some();
    let mut state = state;

    // A staged file beside a state that says "unconfirmed": is it the backup
    // that state was written for? If it is, that swap never happened (the swap
    // is the renaming of this very file), and the live file is still the old
    // books: the swap is taken up again, or given up if it has waited too long.
    // A state written by 0.5.0 or 0.5.1 does not say which file it was for;
    // there the staged file can only be that one, since those versions had no
    // way to stage another while a restore was unconfirmed.
    // If it is some other file, the live file may be a backup that WAS swapped
    // in and never confirmed, with the previous books in the kept copy. That
    // restore is settled first, as if nothing were staged: the kept copy must
    // not be written over, nor the state cleared, on account of another file.
    // And the staged file is not left to be applied at some later start, over
    // whatever has been entered by then: it is set aside now, and named.
    let unconfirmed = matches!(
        state,
        Some(RestoreState {
            phase: Phase::Unconfirmed,
            ..
        })
    );
    let never_swapped = match written_for {
        Some(mark) => Some(mark) == staged_file.map(|stamp| stamp.mark()),
        None => true,
    };
    if unconfirmed && staged && !never_swapped {
        let name = free_not_applied_name(files, dir)?;
        files
            .rename(&pending, &dir.join(&name))
            .map_err(|error| failed("Could not set a second restore aside", error))?;
        *set_aside = Some(name);
        staged = false;
    }

    // A backup that has been waiting since some earlier day never replaces
    // books that are there (see `STAGED_FOR_AT_MOST`), whether they are in the
    // live file or only in the copy an earlier restore set aside. With no
    // books at all it is still used: old ones are better than none.
    // (While a rollback is being finished, that comes first: the staged file
    // is looked at again at the next start.)
    let mut expired = None;
    let rolling_back = matches!(
        state,
        Some(RestoreState {
            phase: Phase::RollingBack,
            ..
        })
    );
    if staged && !rolling_back {
        let books = !nothing_in(files, &live).map_err(uncertain)?
            || files.exists(&aside).map_err(uncertain)?;
        let stale = staged_file.is_some_and(|stamp| waited_too_long(stamp.written, files.now()));
        if books && stale {
            // Here a state file, if there is one, is for this very staged file
            // (see above): its swap never happened, and the live file must not
            // be confirmed as if it had. So the state goes first; stopping
            // right after that leaves a plain staged file for the next start.
            if state.is_some() {
                files
                    .remove(&dir.join(STATE))
                    .map_err(|error| failed("Could not clear an unfinished restore", error))?;
                state = None;
            }
            // Kept, out of the way, in case it is the only copy of that backup.
            let name = free_not_applied_name(files, dir)?;
            files
                .rename(&pending, &dir.join(&name))
                .map_err(|error| failed("Could not set an unfinished restore aside", error))?;
            staged = false;
            expired = Some(name);
        }
    }
    let was_expired = expired.is_some();
    // What to say when nothing else happened at this startup.
    let nothing = match expired.clone() {
        Some(name) => Outcome::Expired(name),
        None => Outcome::None,
    };

    match state {
        Some(RestoreState {
            phase: Phase::RollingBack,
            had_previous,
        }) => {
            finish_rollback(files, dir, had_previous)?;
            // "Your data is as it was" must be true: with the old books gone
            // too, the app is about to start empty, and has to say that.
            if had_previous && !files.exists(&live).map_err(uncertain)? {
                return Ok(Outcome::Missing);
            }
            return Ok(Outcome::RolledBack);
        }
        // The swap was made at an earlier launch and never confirmed.
        Some(RestoreState { had_previous, .. }) if !staged => {
            if files.exists(&live).map_err(uncertain)? {
                return Ok(Outcome::Applied);
            }
            // The restored database is gone. Opening would make a new, empty
            // one and then confirm it, discarding the old books for good.
            if had_previous && files.exists(&aside).map_err(uncertain)? {
                record_rollback(files, dir, true)?;
                finish_rollback(files, dir, true)?;
                return Ok(Outcome::RolledBack);
            }
            // Neither database is there. Nothing can be put back; say so
            // rather than start with empty books as if nothing had happened.
            set_orphaned_side_files_aside(files, dir)?;
            files
                .remove(&dir.join(STATE))
                .map_err(|error| failed("Could not clear the restore's progress", error))?;
            let _ = files.remove(&dir.join(ROLLBACK_READY));
            return Ok(match had_previous {
                true => Outcome::Missing,
                false => Outcome::None,
            });
        }
        _ => {}
    }

    // Never finished being written, or only ever a copy for checking.
    let candidate = dir.join(CANDIDATE);
    let _ = files.remove(&dir.join(STAGING));
    let _ = files.remove(&candidate);
    let _ = remove_side_files(files, &candidate);
    let _ = files.remove(&dir.join(ASIDE_PARTIAL));

    let had_previous = files.exists(&live).map_err(uncertain)?;
    if !staged {
        let _ = files.remove(&dir.join(ROLLBACK_READY));
        if had_previous {
            // What an earlier, confirmed restore left is only clutter. (Left
            // for one more start when a stale restore was just set aside.)
            if !was_expired {
                let _ = files.remove(&aside);
            }
            return Ok(nothing);
        }
        if !files.exists(&aside).map_err(uncertain)? {
            return Ok(nothing); // a new install
        }
        // The database file has gone and this copy is the only data left:
        // better the books from before the last restore than empty ones.
        set_orphaned_side_files_aside(files, dir)?;
        files
            .rename(&aside, &live)
            .map_err(|error| failed("Could not put the kept copy of your data in place", error))?;
        return Ok(Outcome::Recovered(expired));
    }

    if had_previous {
        let partial = dir.join(ASIDE_PARTIAL);
        let mut copied = copy_and_settle(&live, &partial).await;
        for _ in 1..copy_attempts {
            if copied.is_ok() {
                break;
            }
            // The previous instance of the app may still be letting go of it.
            let _ = files.remove(&partial);
            let _ = tauri::async_runtime::spawn_blocking(|| {
                std::thread::sleep(Duration::from_secs(1));
            })
            .await;
            copied = copy_and_settle(&live, &partial).await;
        }
        if let Err(reason) = copied {
            // The current data cannot be kept safe, so it is not replaced.
            let _ = files.remove(&partial);
            let _ = files.remove(&dir.join(ROLLBACK_READY));
            files
                .remove(&dir.join(STATE))
                .and_then(|()| files.remove(&pending))
                .map_err(|error| failed("Could not withdraw the restore", error))?;
            return Ok(Outcome::Abandoned(reason));
        }
        files
            .rename(&partial, &aside)
            .map_err(|error| failed("Could not keep a copy of your current data", error))?;
    }
    // With no live database, a copy already set aside is the previous data:
    // an earlier launch made it and stopped, and the live file has since gone.
    // It is the only copy there is, so it stays as what a rejection goes back to.
    let had_previous = had_previous || files.exists(&aside).map_err(uncertain)?;
    files
        .write(
            &dir.join(ROLLBACK_READY),
            RestoreState {
                phase: Phase::RollingBack,
                had_previous,
            }
            .text(),
        )
        .map_err(|error| failed("Could not prepare the restore", error))?;
    // With the mark of the file about to be swapped in, so that a later start
    // can tell whether a staged file it finds is this one.
    let unconfirmed = RestoreState {
        phase: Phase::Unconfirmed,
        had_previous,
    };
    let text = match staged_file.map(|stamp| stamp.mark()) {
        Some((bytes, nanos)) => format!("{} {bytes} {nanos}", unconfirmed.text()),
        None => unconfirmed.text().to_string(),
    };
    files
        .write(&dir.join(STATE), &text)
        .map_err(|error| failed("Could not record the restore's progress", error))?;
    if files.exists(&live).map_err(uncertain)? {
        // SQLite closed the old database cleanly above, so anything still beside
        // it holds nothing the main file lacks, and must not meet the new file.
        remove_side_files(files, &live)?;
    } else {
        // Their main file is not there to say what they are worth.
        set_orphaned_side_files_aside(files, dir)?;
    }
    files
        .rename(&pending, &live)
        .map_err(|error| failed("Could not move the backup into place", error))?;
    Ok(Outcome::Applied)
}

/// The restored database opened, upgraded and passed its checks.
fn confirm(files: &impl Files, dir: &Path) -> Result<(), String> {
    let state = dir.join(STATE);
    let waiting = files
        .exists(&state)
        .map_err(|error| failed("Could not record that the restore is complete", error))?;
    // Not there: an earlier call already confirmed this restore.
    if waiting {
        // One step: the state file becomes the note that the restore has yet
        // to be announced. From here on nothing can undo the restore, and
        // there is no moment at which it is final but not noted, nor noted
        // but not final.
        files
            .rename(&state, &dir.join(UNANNOUNCED))
            .map_err(|error| failed("Could not record that the restore is complete", error))?;
    }
    // Cleared at a later launch if not now.
    let _ = files.remove(&dir.join(ASIDE));
    let _ = files.remove(&dir.join(ROLLBACK_READY));
    Ok(())
}

/// The restored database could not be used: put the previous one back.
/// Returns whether there was previous data to put back.
fn reject(files: &impl Files, dir: &Path) -> Result<bool, String> {
    let Some(state) = read_state(files, dir)? else {
        return Err("No restore is waiting to be undone.".to_string());
    };
    if state.had_previous && state.phase == Phase::Unconfirmed {
        let kept = files
            .exists(&dir.join(ASIDE))
            .map_err(|error| failed("Could not check for your previous data", error))?;
        if !kept {
            // Never discard the only database there is.
            return Err("The copy of your previous data could not be found.".to_string());
        }
    }
    record_rollback(files, dir, state.had_previous)?;
    finish_rollback(files, dir, state.had_previous)?;
    Ok(state.had_previous)
}

/// Withdraw a staged restore that has not been applied.
fn cancel_staged(files: &impl Files, dir: &Path) -> Result<(), String> {
    let _ = files.remove(&dir.join(STAGING));
    let pending = dir.join(PENDING);
    files
        .remove(&pending)
        .and_then(|()| files.exists(&pending))
        .map_err(|error| error.to_string())
        .and_then(|still_there| match still_there {
            false => Ok(()),
            true => Err("the staged backup is still in place".to_string()),
        })
}

fn data_dir<R: Runtime>(app: &AppHandle<R>) -> Result<PathBuf, String> {
    app.path()
        .app_config_dir()
        .map_err(|error| failed("Could not find the app's data folder", error))
}

/// Close the live database if the webview has it open (after a page reload it
/// still is), so that no connection holds the files being replaced.
async fn close_live_database(db_instances: &DbInstances) {
    let loaded = db_instances.0.write().await.remove(LIVE_DB);
    if let Some(DbPool::Sqlite(pool)) = loaded {
        pool.close().await;
    }
}

/// One restore command at a time. A page that reloads asks for the startup
/// step again, possibly while the first request is still swapping files; the
/// second must see the finished result, not copy the half-swapped state.
#[derive(Default)]
pub struct RestoreLock(tauri::async_runtime::Mutex<()>);

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StartupRestore {
    /// `none`, `applied`, `rolledBack`, `abandoned`, `recovered`, `missing` or `expired`.
    outcome: &'static str,
    /// Why the restore was abandoned.
    reason: Option<String>,
    /// The file, in the data folder, a stale staged backup was set aside as.
    kept_as: Option<String>,
    /// A restore was confirmed at an earlier start that stopped before the
    /// person could be told. Tell them now, then call `restore_announced`.
    restored_earlier: bool,
}

/// Apply a staged restore, or pick up one an earlier launch left unfinished.
/// Call before opening the database. On `applied`, open the database and then
/// call `confirm_restore` or `reject_restore`. On an error, do not open it.
#[tauri::command]
pub async fn begin_restore_at_startup<R: Runtime>(
    app: AppHandle<R>,
    db_instances: State<'_, DbInstances>,
    lock: State<'_, RestoreLock>,
) -> Result<StartupRestore, String> {
    let _one_at_a_time = lock.0.lock().await;
    close_live_database(&db_instances).await;
    let mut set_aside = None;
    let outcome = begin_reporting(&Disk::PATIENT, &data_dir(&app)?, 3, &mut set_aside).await?;
    let mut found = match outcome {
        Outcome::None => StartupRestore {
            outcome: "none",
            reason: None,
            kept_as: None,
            restored_earlier: false,
        },
        Outcome::Applied => StartupRestore {
            outcome: "applied",
            reason: None,
            kept_as: None,
            restored_earlier: false,
        },
        Outcome::RolledBack => StartupRestore {
            outcome: "rolledBack",
            reason: None,
            kept_as: None,
            restored_earlier: false,
        },
        Outcome::Abandoned(reason) => StartupRestore {
            outcome: "abandoned",
            reason: Some(reason),
            kept_as: None,
            restored_earlier: false,
        },
        Outcome::Recovered(set_aside) => StartupRestore {
            outcome: "recovered",
            reason: None,
            kept_as: set_aside,
            restored_earlier: false,
        },
        Outcome::Missing => StartupRestore {
            outcome: "missing",
            reason: None,
            kept_as: None,
            restored_earlier: false,
        },
        Outcome::Expired(name) => StartupRestore {
            outcome: "expired",
            reason: None,
            kept_as: Some(name),
            restored_earlier: false,
        },
    };
    // A staged file moved out of the way while another restore was settled.
    if found.kept_as.is_none() {
        found.kept_as = set_aside;
    }
    // (When a restore was just applied, it is announced on being confirmed.)
    found.restored_earlier = found.outcome != "applied"
        && Disk::PATIENT
            .exists(&data_dir(&app)?.join(UNANNOUNCED))
            .unwrap_or(false);
    Ok(found)
}

/// The person has been told that their data was restored.
#[tauri::command]
pub async fn restore_announced<R: Runtime>(
    app: AppHandle<R>,
    lock: State<'_, RestoreLock>,
) -> Result<(), String> {
    let _one_at_a_time = lock.0.lock().await;
    let dir = data_dir(&app)?;
    off_the_main_thread(move || {
        Disk { attempts: 8 }
            .remove(&dir.join(UNANNOUNCED))
            .map_err(|error| error.to_string())
    })
    .await
}

/// Run file work that may wait (see `Disk`) off the main thread, where a
/// command that is not `async` would run and freeze the window meanwhile.
async fn off_the_main_thread<T: Send + 'static>(
    work: impl FnOnce() -> Result<T, String> + Send + 'static,
) -> Result<T, String> {
    tauri::async_runtime::spawn_blocking(work)
        .await
        .map_err(|error| error.to_string())?
}

/// The restored database is good: make the restore permanent.
#[tauri::command]
pub async fn confirm_restore<R: Runtime>(
    app: AppHandle<R>,
    lock: State<'_, RestoreLock>,
) -> Result<(), String> {
    let _one_at_a_time = lock.0.lock().await;
    let dir = data_dir(&app)?;
    off_the_main_thread(move || confirm(&Disk::PATIENT, &dir)).await
}

/// The restored database cannot be used: put the previous data back. Returns
/// whether there was previous data (there is none on a new install).
#[tauri::command]
pub async fn reject_restore<R: Runtime>(
    app: AppHandle<R>,
    db_instances: State<'_, DbInstances>,
    lock: State<'_, RestoreLock>,
) -> Result<bool, String> {
    let _one_at_a_time = lock.0.lock().await;
    close_live_database(&db_instances).await;
    let dir = data_dir(&app)?;
    off_the_main_thread(move || reject(&Disk::PATIENT, &dir)).await
}

/// Withdraw a staged restore, for when the app could not restart to apply it.
#[tauri::command]
pub async fn cancel_staged_restore<R: Runtime>(
    app: AppHandle<R>,
    lock: State<'_, RestoreLock>,
) -> Result<(), String> {
    let _one_at_a_time = lock.0.lock().await;
    let dir = data_dir(&app)?;
    off_the_main_thread(move || cancel_staged(&Disk { attempts: 8 }, &dir)).await
}

#[cfg(test)]
mod tests {
    use super::*;
    use sqlx::sqlite::SqliteConnection;
    use std::sync::atomic::{AtomicUsize, Ordering};

    const QUICK: Disk = Disk { attempts: 1 };

    /// The disk, this much later: the files are as they were left, and the clock has moved on.
    struct Later(Duration);

    impl Files for Later {
        fn exists(&self, path: &Path) -> io::Result<bool> {
            QUICK.exists(path)
        }
        fn remove(&self, path: &Path) -> io::Result<()> {
            QUICK.remove(path)
        }
        fn rename(&self, from: &Path, to: &Path) -> io::Result<()> {
            QUICK.rename(from, to)
        }
        fn write(&self, path: &Path, contents: &str) -> io::Result<()> {
            QUICK.write(path, contents)
        }
        fn read(&self, path: &Path) -> io::Result<Option<String>> {
            QUICK.read(path)
        }
        fn stamp(&self, path: &Path) -> io::Result<Option<Stamp>> {
            QUICK.stamp(path)
        }
        fn now(&self) -> SystemTime {
            SystemTime::now() + self.0
        }
    }

    /// The disk, except that the Nth operation (checks and reads included)
    /// fails without doing anything, as if the app had stopped there.
    struct StopsAt {
        operation: usize,
        done: AtomicUsize,
    }

    impl StopsAt {
        fn new(operation: usize) -> Self {
            Self {
                operation,
                done: AtomicUsize::new(0),
            }
        }

        fn step(&self) -> io::Result<()> {
            if self.done.fetch_add(1, Ordering::SeqCst) + 1 == self.operation {
                return Err(io::Error::other("stopped here"));
            }
            Ok(())
        }

        fn reached(&self) -> bool {
            self.done.load(Ordering::SeqCst) >= self.operation
        }
    }

    impl Files for StopsAt {
        fn exists(&self, path: &Path) -> io::Result<bool> {
            self.step()?;
            QUICK.exists(path)
        }
        fn remove(&self, path: &Path) -> io::Result<()> {
            self.step()?;
            QUICK.remove(path)
        }
        fn rename(&self, from: &Path, to: &Path) -> io::Result<()> {
            self.step()?;
            QUICK.rename(from, to)
        }
        fn write(&self, path: &Path, contents: &str) -> io::Result<()> {
            self.step()?;
            QUICK.write(path, contents)
        }
        fn stamp(&self, path: &Path) -> io::Result<Option<Stamp>> {
            self.step()?;
            QUICK.stamp(path)
        }
        fn read(&self, path: &Path) -> io::Result<Option<String>> {
            self.step()?;
            QUICK.read(path)
        }
    }

    /// A fresh, empty folder for one test, removed when the guard drops.
    struct Folder(PathBuf);

    impl Folder {
        fn new(name: &str) -> Self {
            // Tests run side by side and share fixture names, so each folder gets its own number.
            static NEXT: AtomicUsize = AtomicUsize::new(0);
            let path = std::env::temp_dir().join(format!(
                "invoice-restore-test-{name}-{}-{}",
                std::process::id(),
                NEXT.fetch_add(1, Ordering::SeqCst)
            ));
            let _ = fs::remove_dir_all(&path);
            fs::create_dir_all(&path).expect("create test folder");
            Self(path)
        }

        fn path(&self, name: &str) -> PathBuf {
            self.0.join(name)
        }

        fn names(&self) -> Vec<String> {
            let mut names: Vec<String> = fs::read_dir(&self.0)
                .expect("read folder")
                .map(|entry| {
                    entry
                        .expect("entry")
                        .file_name()
                        .into_string()
                        .expect("name")
                })
                // Has tests of its own; it is not one of the files a swap moves about.
                .filter(|name| name != UNANNOUNCED)
                .collect();
            names.sort();
            names
        }
    }

    impl Drop for Folder {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    async fn open(file: &Path) -> SqliteConnection {
        SqliteConnectOptions::new()
            .filename(file)
            .create_if_missing(true)
            .connect()
            .await
            .expect("open database")
    }

    async fn run(connection: &mut SqliteConnection, sql: &str) {
        sqlx::query(sql)
            .execute(connection)
            .await
            .unwrap_or_else(|error| panic!("{sql}: {error}"));
    }

    /// A single-file database holding `notes`.
    async fn database(file: &Path, notes: &[&str]) {
        let mut connection = open(file).await;
        run(&mut connection, "CREATE TABLE notes (text TEXT NOT NULL)").await;
        for note in notes {
            sqlx::query("INSERT INTO notes (text) VALUES (?)")
                .bind(note)
                .execute(&mut connection)
                .await
                .expect("insert");
        }
        connection.close().await.expect("close");
    }

    /// Every note in the database at `file`, after checking it is sound.
    async fn notes_in(file: &Path) -> Vec<String> {
        let mut connection = SqliteConnectOptions::new()
            .filename(file)
            .create_if_missing(false)
            .connect()
            .await
            .expect("open database");
        let check: String = sqlx::query("PRAGMA integrity_check")
            .fetch_one(&mut connection)
            .await
            .expect("integrity check")
            .get(0);
        assert_eq!(check, "ok");
        let notes = sqlx::query("SELECT text FROM notes ORDER BY rowid")
            .fetch_all(&mut connection)
            .await
            .expect("read notes")
            .iter()
            .map(|row| row.get(0))
            .collect();
        connection.close().await.expect("close");
        notes
    }

    const NEW: [&str; 1] = ["restored"];

    /// How the old database was left when the app last stopped.
    #[derive(Clone, Copy, Debug)]
    enum Left {
        /// Closed normally: a single file.
        Clean,
        /// Its newest note is only in the `-wal`.
        ChangesInWal,
        /// Stopped in the middle of a change: the main file is half rewritten
        /// and the `-journal` holds what is needed to undo that.
        HalfWrittenWithJournal,
    }

    const EVERY_WAY_LEFT: [Left; 3] = [
        Left::Clean,
        Left::ChangesInWal,
        Left::HalfWrittenWithJournal,
    ];

    /// Put an old database, left as described, at `dir/invoice.db`, and return
    /// the notes a correct reading of it gives.
    async fn old_database(folder: &Folder, left: Left) -> Vec<String> {
        let live = folder.path(LIVE);
        match left {
            Left::Clean => {
                database(&live, &["old one", "old two"]).await;
                vec!["old one".into(), "old two".into()]
            }
            Left::ChangesInWal => {
                let work = Folder::new("fixture-wal");
                let file = work.path(LIVE);
                let mut connection = open(&file).await;
                run(&mut connection, "PRAGMA journal_mode = WAL").await;
                run(&mut connection, "PRAGMA wal_autocheckpoint = 0").await;
                run(&mut connection, "CREATE TABLE notes (text TEXT NOT NULL)").await;
                run(&mut connection, "INSERT INTO notes VALUES ('old one')").await;
                run(&mut connection, "PRAGMA wal_checkpoint(TRUNCATE)").await;
                run(&mut connection, "INSERT INTO notes VALUES ('old two')").await;
                // As the files are while the app is running: copy them as a
                // sudden stop would leave them.
                fs::copy(&file, &live).expect("copy main file");
                fs::copy(with_suffix(&file, "-wal"), with_suffix(&live, "-wal")).expect("copy wal");
                connection.close().await.expect("close");
                assert_eq!(
                    notes_in(&{
                        let alone = work.path("main-file-alone.db");
                        fs::copy(&live, &alone).expect("copy");
                        alone
                    })
                    .await,
                    ["old one"],
                    "the fixture's newest note must be in the -wal only"
                );
                vec!["old one".into(), "old two".into()]
            }
            Left::HalfWrittenWithJournal => {
                let work = Folder::new("fixture-journal");
                let file = work.path(LIVE);
                let mut connection = open(&file).await;
                run(&mut connection, "PRAGMA journal_mode = DELETE").await;
                run(&mut connection, "CREATE TABLE notes (text TEXT NOT NULL)").await;
                run(
                    &mut connection,
                    "WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 400) \
                     INSERT INTO notes SELECT 'old ' || i || ' ' || hex(zeroblob(400)) FROM n",
                )
                .await;
                let before: Vec<String> = sqlx::query("SELECT text FROM notes ORDER BY rowid")
                    .fetch_all(&mut connection)
                    .await
                    .expect("read")
                    .iter()
                    .map(|row| row.get(0))
                    .collect();
                // A tiny cache makes SQLite write changed pages into the main
                // file before the transaction ends.
                run(&mut connection, "PRAGMA cache_size = 5").await;
                run(&mut connection, "BEGIN").await;
                run(
                    &mut connection,
                    "UPDATE notes SET text = 'half-written ' || text",
                )
                .await;
                fs::copy(&file, &live).expect("copy main file");
                fs::copy(
                    with_suffix(&file, "-journal"),
                    with_suffix(&live, "-journal"),
                )
                .expect("copy journal");
                run(&mut connection, "ROLLBACK").await;
                connection.close().await.expect("close");
                let main_file_alone = fs::read(&live).expect("read");
                assert_ne!(
                    main_file_alone,
                    fs::read(&file).expect("read"),
                    "the fixture's main file must hold part of the unfinished change"
                );
                before
            }
        }
    }

    async fn stage(folder: &Folder) {
        database(&folder.path(PENDING), &NEW).await;
    }

    #[test]
    fn the_state_file_round_trips_and_rejects_anything_else() {
        for phase in [Phase::Unconfirmed, Phase::RollingBack] {
            for had_previous in [true, false] {
                let state = RestoreState {
                    phase,
                    had_previous,
                };
                assert_eq!(RestoreState::parse(state.text()), Some(state));
            }
        }
        assert_eq!(RestoreState::parse(""), None);
        assert_eq!(RestoreState::parse("unconfirmed"), None);

        // With the mark of the staged file it was written for, and nothing else.
        let marked = "unconfirmed previous 4096 1797430000123456789";
        assert_eq!(
            RestoreState::parse(marked),
            RestoreState::parse("unconfirmed previous")
        );
        assert_eq!(staged_mark(marked), Some((4096, 1797430000123456789)));
        assert_eq!(staged_mark("unconfirmed previous"), None);
        assert_eq!(RestoreState::parse("unconfirmed previous 4096"), None);
        assert_eq!(RestoreState::parse("unconfirmed previous big recent"), None);
        assert_eq!(RestoreState::parse("unconfirmed previous 1 2 3"), None);
    }

    /// The state file as a swap of the staged file now in `folder` writes it.
    fn state_for_the_staged_file(folder: &Folder, words: &str) -> String {
        let (bytes, nanos) = QUICK
            .stamp(&folder.path(PENDING))
            .expect("read")
            .expect("staged")
            .mark();
        format!("{words} {bytes} {nanos}")
    }

    #[sqlx::test]
    async fn nothing_staged_changes_nothing() {
        let folder = Folder::new("nothing");
        database(&folder.path(LIVE), &["old"]).await;
        fs::write(folder.path(STAGING), b"half a backup").expect("leftover");
        fs::write(folder.path(ASIDE), b"left by an earlier restore").expect("leftover");

        assert_eq!(begin(&QUICK, &folder.0, 1).await, Ok(Outcome::None));

        assert_eq!(folder.names(), [LIVE]);
        assert_eq!(notes_in(&folder.path(LIVE)).await, ["old"]);
    }

    #[sqlx::test]
    async fn a_folder_that_does_not_exist_yet_is_a_first_run() {
        let folder = Folder::new("first-run");
        assert_eq!(
            begin(&QUICK, &folder.path("not-made-yet"), 1).await,
            Ok(Outcome::None)
        );
    }

    #[sqlx::test]
    async fn swaps_the_backup_in_and_keeps_the_old_data_until_confirmed() {
        for left in EVERY_WAY_LEFT {
            let folder = Folder::new("swap");
            let old = old_database(&folder, left).await;
            stage(&folder).await;

            assert_eq!(
                begin(&QUICK, &folder.0, 1).await,
                Ok(Outcome::Applied),
                "{left:?}"
            );

            assert_eq!(
                folder.names(),
                [ASIDE, LIVE, ROLLBACK_READY, STATE],
                "{left:?}"
            );
            assert_eq!(notes_in(&folder.path(ASIDE)).await, old, "{left:?}");
            confirm(&QUICK, &folder.0).expect("confirm");
            assert_eq!(folder.names(), [LIVE], "{left:?}");
            assert_eq!(notes_in(&folder.path(LIVE)).await, NEW, "{left:?}");
        }
    }

    #[sqlx::test]
    async fn rejecting_puts_all_of_the_old_data_back() {
        for left in EVERY_WAY_LEFT {
            let folder = Folder::new("reject");
            let old = old_database(&folder, left).await;
            stage(&folder).await;
            assert_eq!(begin(&QUICK, &folder.0, 1).await, Ok(Outcome::Applied));
            // Opening the backup left files of its own beside it.
            for side in SIDES {
                fs::write(with_suffix(&folder.path(LIVE), side), b"the backup's").expect("side");
            }

            assert_eq!(reject(&QUICK, &folder.0), Ok(true), "{left:?}");

            assert_eq!(folder.names(), [LIVE], "{left:?}");
            assert_eq!(notes_in(&folder.path(LIVE)).await, old, "{left:?}");
            assert_eq!(begin(&QUICK, &folder.0, 1).await, Ok(Outcome::None));
        }
    }

    #[sqlx::test]
    async fn a_new_install_can_restore_and_can_reject() {
        let folder = Folder::new("fresh-confirm");
        stage(&folder).await;
        assert_eq!(begin(&QUICK, &folder.0, 1).await, Ok(Outcome::Applied));
        confirm(&QUICK, &folder.0).expect("confirm");
        assert_eq!(folder.names(), [LIVE]);
        assert_eq!(notes_in(&folder.path(LIVE)).await, NEW);

        let folder = Folder::new("fresh-reject");
        fs::write(folder.path(PENDING), b"not a database").expect("pending");
        assert_eq!(begin(&QUICK, &folder.0, 1).await, Ok(Outcome::Applied));
        // Nothing to go back to, so the unusable file is simply removed.
        assert_eq!(reject(&QUICK, &folder.0), Ok(false));
        assert!(folder.names().is_empty());
    }

    #[sqlx::test]
    async fn data_that_cannot_be_copied_first_is_not_replaced() {
        let folder = Folder::new("abandon");
        fs::write(folder.path(LIVE), b"not a database, but all there is").expect("live");
        stage(&folder).await;

        let outcome = begin(&QUICK, &folder.0, 1).await.expect("begin");

        assert!(matches!(outcome, Outcome::Abandoned(_)), "{outcome:?}");
        assert_eq!(folder.names(), [LIVE]);
        assert_eq!(
            fs::read(folder.path(LIVE)).expect("read"),
            b"not a database, but all there is"
        );
    }

    #[sqlx::test]
    async fn a_confirmed_restore_is_never_undone() {
        let folder = Folder::new("confirmed");
        old_database(&folder, Left::Clean).await;
        stage(&folder).await;
        assert_eq!(begin(&QUICK, &folder.0, 1).await, Ok(Outcome::Applied));
        // Confirmed, but the old copy could not be cleared away.
        let stops = StopsAt::new(3);
        confirm(&stops, &folder.0).expect("confirmed all the same");
        assert_eq!(folder.names(), [ASIDE, LIVE]);

        assert_eq!(
            reject(&QUICK, &folder.0),
            Err("No restore is waiting to be undone.".to_string())
        );
        assert_eq!(begin(&QUICK, &folder.0, 1).await, Ok(Outcome::None));
        assert_eq!(folder.names(), [LIVE]);
        assert_eq!(notes_in(&folder.path(LIVE)).await, NEW);
    }

    #[sqlx::test]
    async fn a_restore_that_cannot_be_confirmed_stays_open_to_rejection() {
        let folder = Folder::new("unconfirmed");
        let old = old_database(&folder, Left::Clean).await;
        stage(&folder).await;
        assert_eq!(begin(&QUICK, &folder.0, 1).await, Ok(Outcome::Applied));

        assert!(confirm(&StopsAt::new(2), &folder.0).is_err());

        // The caller must not let the app be used; the next launch asks again.
        assert_eq!(begin(&QUICK, &folder.0, 1).await, Ok(Outcome::Applied));
        assert_eq!(reject(&QUICK, &folder.0), Ok(true));
        assert_eq!(notes_in(&folder.path(LIVE)).await, old);
        // And nothing is left that would announce a restore that was undone.
        assert!(!folder.path(UNANNOUNCED).exists());
    }

    #[sqlx::test]
    async fn the_previous_data_is_never_discarded_when_its_copy_is_missing() {
        let folder = Folder::new("no-copy");
        old_database(&folder, Left::Clean).await;
        stage(&folder).await;
        assert_eq!(begin(&QUICK, &folder.0, 1).await, Ok(Outcome::Applied));
        fs::remove_file(folder.path(ASIDE)).expect("remove");

        assert!(reject(&QUICK, &folder.0).is_err());

        assert_eq!(notes_in(&folder.path(LIVE)).await, NEW);
    }

    /// Make the file at `path` look as if it was written this long ago.
    fn written(path: &Path, ago: Duration) {
        dated(path, SystemTime::now() - ago);
    }

    fn dated(path: &Path, when: SystemTime) {
        fs::File::options()
            .write(true)
            .open(path)
            .and_then(|file| file.set_modified(when))
            .expect("set the file's time");
    }

    const LONG_AGO: Duration = Duration::from_secs(2 * 60 * 60);
    const FIRST_NOT_APPLIED: &str = "restore-not-applied.db";

    fn expired_as(name: &str) -> Result<Outcome, String> {
        Ok(Outcome::Expired(name.to_string()))
    }

    #[test]
    fn a_staged_backup_is_good_for_an_hour_by_a_clock_that_can_be_trusted() {
        let now = SystemTime::now();
        let minute = Duration::from_secs(60);
        assert!(!waited_too_long(now, now));
        assert!(!waited_too_long(now - STAGED_FOR_AT_MOST + minute, now));
        assert!(waited_too_long(now - STAGED_FOR_AT_MOST - minute, now));
        // Dated a little ahead: two clocks never agree to the second.
        assert!(!waited_too_long(now + minute, now));
        // Dated well ahead: the clock has been changed, and its age cannot be known.
        assert!(waited_too_long(now + CLOCK_SLACK + minute, now));
    }

    #[sqlx::test]
    async fn a_backup_staged_long_ago_never_replaces_the_books_that_are_there() {
        for left in EVERY_WAY_LEFT {
            let folder = Folder::new("stale");
            let old = old_database(&folder, left).await;
            let before = folder.names();
            stage(&folder).await;
            written(
                &folder.path(PENDING),
                STAGED_FOR_AT_MOST + Duration::from_secs(60),
            );

            assert_eq!(
                begin(&QUICK, &folder.0, 1).await,
                expired_as(FIRST_NOT_APPLIED),
                "{left:?}"
            );

            // The books are exactly as they were, side files and all; the old backup is kept, out of the way.
            let mut expected = before.clone();
            expected.push(FIRST_NOT_APPLIED.to_string());
            expected.sort();
            assert_eq!(folder.names(), expected, "{left:?}");
            assert_eq!(
                notes_in(&folder.path(FIRST_NOT_APPLIED)).await,
                NEW,
                "{left:?}"
            );
            assert_eq!(notes_in(&folder.path(LIVE)).await, old, "{left:?}");

            // And it stays out of the way: the next start finds nothing waiting.
            assert_eq!(
                begin(&QUICK, &folder.0, 1).await,
                Ok(Outcome::None),
                "{left:?}"
            );
            assert_eq!(notes_in(&folder.path(LIVE)).await, old, "{left:?}");
        }
    }

    #[sqlx::test]
    async fn a_backup_dated_well_ahead_of_the_clock_is_not_applied_either() {
        let folder = Folder::new("ahead");
        let old = old_database(&folder, Left::Clean).await;
        stage(&folder).await;
        dated(
            &folder.path(PENDING),
            SystemTime::now() + Duration::from_secs(24 * 60 * 60),
        );

        assert_eq!(
            begin(&QUICK, &folder.0, 1).await,
            expired_as(FIRST_NOT_APPLIED)
        );

        assert_eq!(notes_in(&folder.path(LIVE)).await, old);
    }

    #[sqlx::test]
    async fn one_set_aside_backup_is_never_written_over_by_the_next() {
        let folder = Folder::new("stale-twice");
        let old = old_database(&folder, Left::Clean).await;
        stage(&folder).await;
        written(&folder.path(PENDING), LONG_AGO);
        assert_eq!(
            begin(&QUICK, &folder.0, 1).await,
            expired_as(FIRST_NOT_APPLIED)
        );

        database(&folder.path(PENDING), &["another old backup"]).await;
        written(&folder.path(PENDING), LONG_AGO);
        assert_eq!(
            begin(&QUICK, &folder.0, 1).await,
            expired_as("restore-not-applied-2.db")
        );

        assert_eq!(notes_in(&folder.path(FIRST_NOT_APPLIED)).await, NEW);
        assert_eq!(
            notes_in(&folder.path("restore-not-applied-2.db")).await,
            ["another old backup"]
        );
        assert_eq!(notes_in(&folder.path(LIVE)).await, old);
    }

    #[sqlx::test]
    async fn a_backup_staged_within_the_hour_is_applied() {
        let folder = Folder::new("fresh");
        old_database(&folder, Left::Clean).await;
        stage(&folder).await;
        written(
            &folder.path(PENDING),
            STAGED_FOR_AT_MOST - Duration::from_secs(60),
        );

        assert_eq!(begin(&QUICK, &folder.0, 1).await, Ok(Outcome::Applied));

        assert_eq!(notes_in(&folder.path(LIVE)).await, NEW);
    }

    #[sqlx::test]
    async fn a_backup_staged_long_ago_is_still_used_when_there_are_no_books_at_all() {
        let folder = Folder::new("stale-only");
        stage(&folder).await;
        written(&folder.path(PENDING), STAGED_FOR_AT_MOST * 48);

        assert_eq!(begin(&QUICK, &folder.0, 1).await, Ok(Outcome::Applied));

        assert_eq!(notes_in(&folder.path(LIVE)).await, NEW);
    }

    #[sqlx::test]
    async fn a_backup_staged_long_ago_never_replaces_books_that_survive_only_in_the_kept_copy() {
        // No state; a state written for this very staged file (its swap was cut
        // short); a state from 0.5.0 or 0.5.1, which does not say which file it
        // was written for and can only have been for this one.
        for state in ["none", "for this file", "does not say"] {
            let folder = Folder::new("stale-kept-copy");
            // The live file has gone; the copy an earlier restore set aside is all there is.
            database(&folder.path(ASIDE), &["the only books"]).await;
            stage(&folder).await;
            written(&folder.path(PENDING), LONG_AGO);
            match state {
                "for this file" => fs::write(
                    folder.path(STATE),
                    state_for_the_staged_file(&folder, "unconfirmed previous"),
                )
                .expect("state"),
                "does not say" => {
                    fs::write(folder.path(STATE), "unconfirmed previous").expect("state")
                }
                _ => {}
            }

            let first = begin(&QUICK, &folder.0, 1).await;

            assert_eq!(
                first,
                Ok(Outcome::Recovered(Some(FIRST_NOT_APPLIED.to_string()))),
                "{state}"
            );

            assert_eq!(folder.names(), [LIVE, FIRST_NOT_APPLIED], "{state}");
            assert_eq!(
                notes_in(&folder.path(LIVE)).await,
                ["the only books"],
                "{state}"
            );
            // Nothing is left for a later start, or a confirmation, to act on.
            assert!(confirm(&QUICK, &folder.0).is_ok());
            assert_eq!(begin(&QUICK, &folder.0, 1).await, Ok(Outcome::None));
            assert_eq!(notes_in(&folder.path(LIVE)).await, ["the only books"]);
        }
    }

    #[sqlx::test]
    async fn another_staged_file_never_costs_an_unconfirmed_restore_its_way_back() {
        // Books A; backup B swapped in and not yet confirmed; then a third file, C, turns up
        // staged (a second copy of the app, or an older version of it, put it there).
        for age in [Duration::ZERO, LONG_AGO] {
            let case = format!("C staged {age:?} ago");
            let folder = Folder::new("third-file");
            let old = old_database(&folder, Left::Clean).await;
            stage(&folder).await;
            assert_eq!(begin(&QUICK, &folder.0, 1).await, Ok(Outcome::Applied));
            database(&folder.path(PENDING), &["a third file"]).await;
            written(&folder.path(PENDING), age);

            // B is settled first, with its way back intact, however often the app starts.
            // The third file is set aside at the first of those starts, and named: it is
            // not left to be applied later over whatever has been entered by then.
            let mut set_aside = None;
            assert_eq!(
                begin_reporting(&QUICK, &folder.0, 1, &mut set_aside).await,
                Ok(Outcome::Applied),
                "{case}"
            );
            assert_eq!(set_aside.as_deref(), Some(FIRST_NOT_APPLIED), "{case}");
            for _ in 0..2 {
                assert_eq!(notes_in(&folder.path(LIVE)).await, NEW, "{case}");
                assert_eq!(notes_in(&folder.path(ASIDE)).await, old, "{case}");
                assert!(folder.path(STATE).exists(), "{case}");
                assert!(!folder.path(PENDING).exists(), "{case}");
                assert_eq!(
                    notes_in(&folder.path(FIRST_NOT_APPLIED)).await,
                    ["a third file"],
                    "{case}"
                );
                assert_eq!(
                    begin(&QUICK, &folder.0, 1).await,
                    Ok(Outcome::Applied),
                    "{case}"
                );
            }

            // Rejected: A is back, and stays.
            assert_eq!(reject(&QUICK, &folder.0), Ok(true), "{case}");
            assert_eq!(notes_in(&folder.path(LIVE)).await, old, "{case}");
            assert_eq!(
                begin(&QUICK, &folder.0, 1).await,
                Ok(Outcome::None),
                "{case}"
            );
            assert_eq!(notes_in(&folder.path(LIVE)).await, old, "{case}");
        }
    }

    #[sqlx::test]
    async fn a_swap_that_an_older_version_cut_short_is_taken_up_again_or_given_up() {
        // 0.5.0 and 0.5.1 wrote the state without saying which file it was for, and
        // could stop between writing it and the swap. Found by this version:
        for (state, books, later) in [
            ("unconfirmed previous", true, Duration::ZERO),
            ("unconfirmed previous", true, LONG_AGO),
            ("unconfirmed fresh", false, Duration::ZERO),
            ("unconfirmed fresh", false, LONG_AGO),
        ] {
            let case = format!("{state}, found {later:?} later");
            let folder = Folder::new("older-cut-short");
            let old = match books {
                true => {
                    let old = old_database(&folder, Left::Clean).await;
                    fs::copy(folder.path(LIVE), folder.path(ASIDE)).expect("kept copy");
                    old
                }
                false => Vec::new(),
            };
            stage(&folder).await;
            fs::write(folder.path(STATE), state).expect("state");

            let outcome = begin(&Later(later), &folder.0, 1).await;

            if books && later > STAGED_FOR_AT_MOST {
                // Too long ago to replace the books that are there: they stay, and
                // nothing says a restore happened.
                assert_eq!(outcome, expired_as(FIRST_NOT_APPLIED), "{case}");
                assert_eq!(notes_in(&folder.path(LIVE)).await, old, "{case}");
                assert!(!folder.path(STATE).exists(), "{case}");
                assert!(!folder.path(UNANNOUNCED).exists(), "{case}");
            } else {
                // Recent, or the only data there is: the restore that was asked for is made.
                assert_eq!(outcome, Ok(Outcome::Applied), "{case}");
                assert_eq!(notes_in(&folder.path(LIVE)).await, NEW, "{case}");
                confirm(&QUICK, &folder.0).expect("confirm");
                assert!(folder.path(UNANNOUNCED).exists(), "{case}");
            }
        }
    }

    #[sqlx::test]
    async fn confirming_is_one_step_and_can_be_asked_for_twice() {
        let folder = Folder::new("confirm-once");
        old_database(&folder, Left::Clean).await;
        stage(&folder).await;
        assert_eq!(begin(&QUICK, &folder.0, 1).await, Ok(Outcome::Applied));

        // Stopped at the step itself: not confirmed, and nothing to announce.
        assert!(confirm(&StopsAt::new(2), &folder.0).is_err());
        assert!(folder.path(STATE).exists());
        assert!(!folder.path(UNANNOUNCED).exists());

        confirm(&QUICK, &folder.0).expect("confirm");
        assert!(!folder.path(STATE).exists());
        assert!(folder.path(UNANNOUNCED).exists());
        // A second call (the page was reloaded) changes nothing.
        confirm(&QUICK, &folder.0).expect("confirm again");
        assert!(folder.path(UNANNOUNCED).exists());
        assert_eq!(notes_in(&folder.path(LIVE)).await, NEW);
    }

    #[sqlx::test]
    async fn rejecting_a_later_restore_leaves_an_earlier_one_still_to_be_announced() {
        let folder = Folder::new("earlier-unannounced");
        old_database(&folder, Left::Clean).await;
        stage(&folder).await;
        assert_eq!(begin(&QUICK, &folder.0, 1).await, Ok(Outcome::Applied));
        confirm(&QUICK, &folder.0).expect("confirm");

        // Before the app has said so, another backup is staged, swapped in and rejected.
        database(&folder.path(PENDING), &["a later backup"]).await;
        assert_eq!(begin(&QUICK, &folder.0, 1).await, Ok(Outcome::Applied));
        assert_eq!(reject(&QUICK, &folder.0), Ok(true));

        assert_eq!(notes_in(&folder.path(LIVE)).await, NEW);
        assert!(folder.path(UNANNOUNCED).exists());
    }

    #[sqlx::test]
    async fn a_live_file_emptied_by_an_older_version_mid_restore_is_not_books_to_protect() {
        // 0.4.2 applied a restore by writing over invoice.db, which empties it first.
        // Stopped there, it leaves an empty file beside the whole staged backup.
        let folder = Folder::new("emptied");
        stage(&folder).await;
        written(&folder.path(PENDING), LONG_AGO);
        fs::write(folder.path(LIVE), b"").expect("empty file");

        assert_eq!(begin(&QUICK, &folder.0, 1).await, Ok(Outcome::Applied));

        assert_eq!(notes_in(&folder.path(LIVE)).await, NEW);
        assert!(!folder.path(FIRST_NOT_APPLIED).exists());
    }

    #[sqlx::test]
    async fn an_empty_live_file_with_its_contents_in_a_side_file_is_still_books() {
        let folder = Folder::new("empty-main-with-wal");
        stage(&folder).await;
        written(&folder.path(PENDING), LONG_AGO);
        fs::write(folder.path(LIVE), b"").expect("empty file");
        fs::write(with_suffix(&folder.path(LIVE), "-wal"), b"what was entered").expect("side");

        assert_eq!(
            begin(&QUICK, &folder.0, 1).await,
            expired_as(FIRST_NOT_APPLIED)
        );

        assert_eq!(fs::read(folder.path(LIVE)).expect("read"), b"");
        assert_eq!(
            fs::read(with_suffix(&folder.path(LIVE), "-wal")).expect("read"),
            b"what was entered"
        );
    }

    #[sqlx::test]
    async fn a_confirmed_restore_stays_to_be_announced_until_it_has_been() {
        let folder = Folder::new("unannounced");
        old_database(&folder, Left::Clean).await;
        stage(&folder).await;
        assert_eq!(begin(&QUICK, &folder.0, 1).await, Ok(Outcome::Applied));
        assert!(!folder.path(UNANNOUNCED).exists());

        confirm(&QUICK, &folder.0).expect("confirm");

        // Still there at later starts, whatever else they find, until the app says it has told the person.
        assert!(folder.path(UNANNOUNCED).exists());
        assert_eq!(folder.names(), [LIVE]);
        assert_eq!(begin(&QUICK, &folder.0, 1).await, Ok(Outcome::None));
        assert!(folder.path(UNANNOUNCED).exists());
        assert_eq!(notes_in(&folder.path(LIVE)).await, NEW);
    }

    #[sqlx::test]
    async fn a_restore_that_is_rejected_leaves_nothing_to_announce() {
        let folder = Folder::new("rejected-unannounced");
        old_database(&folder, Left::Clean).await;
        stage(&folder).await;
        assert_eq!(begin(&QUICK, &folder.0, 1).await, Ok(Outcome::Applied));

        assert_eq!(reject(&QUICK, &folder.0), Ok(true));

        assert!(!folder.path(UNANNOUNCED).exists());
        assert_eq!(folder.names(), [LIVE]);
    }

    #[sqlx::test]
    async fn a_rollback_that_finds_no_books_at_all_does_not_say_the_data_is_as_it_was() {
        let folder = Folder::new("rollback-nothing");
        fs::write(folder.path(STATE), "rolling-back previous").expect("state");

        assert_eq!(begin(&QUICK, &folder.0, 1).await, Ok(Outcome::Missing));

        assert!(!folder.path(STATE).exists());
    }

    /// Start a swap and stop it at the `operation`th file operation, as if the
    /// app had been closed there. Returns false once the swap gets through whole.
    async fn swap_stopped_at(folder: &Folder, operation: usize) -> bool {
        let stops = StopsAt::new(operation);
        let _ = begin(&stops, &folder.0, 1).await;
        stops.reached()
    }

    #[sqlx::test]
    async fn a_swap_cut_short_and_found_again_much_later_is_never_reported_as_a_restore() {
        for operation in 1.. {
            let folder = Folder::new("cut-short-then-stale");
            let old = old_database(&folder, Left::Clean).await;
            stage(&folder).await;
            if !swap_stopped_at(&folder, operation).await {
                break;
            }
            // The app is not opened again until much later.
            let swapped = !folder.path(PENDING).exists();

            let outcome = begin(&Later(LONG_AGO), &folder.0, 1).await;

            if swapped {
                // The rename had been made: the backup is in place, to be confirmed or rejected.
                assert_eq!(outcome, Ok(Outcome::Applied), "stopped at {operation}");
                assert_eq!(
                    notes_in(&folder.path(LIVE)).await,
                    NEW,
                    "stopped at {operation}"
                );
                assert_eq!(
                    reject(&QUICK, &folder.0),
                    Ok(true),
                    "stopped at {operation}"
                );
            } else {
                // It had not: the old books stay, and nothing claims otherwise.
                assert_eq!(
                    outcome,
                    expired_as(FIRST_NOT_APPLIED),
                    "stopped at {operation}"
                );
                assert!(!folder.path(STATE).exists(), "stopped at {operation}");
                assert!(reject(&QUICK, &folder.0).is_err(), "stopped at {operation}");
                assert_eq!(
                    begin(&QUICK, &folder.0, 1).await,
                    Ok(Outcome::None),
                    "stopped at {operation}"
                );
            }
            assert_eq!(
                notes_in(&folder.path(LIVE)).await,
                old,
                "stopped at {operation}"
            );
        }
    }

    #[sqlx::test]
    async fn stopping_anywhere_while_a_stale_backup_is_set_aside_keeps_the_books() {
        // With no state, and as a swap of this very file cut short leaves things:
        // a copy kept, the way back made ready, the state written.
        for cut_short in [false, true] {
            for operation in 1.. {
                let folder = Folder::new("stale-stops");
                let old = old_database(&folder, Left::Clean).await;
                stage(&folder).await;
                written(&folder.path(PENDING), LONG_AGO);
                if cut_short {
                    fs::copy(folder.path(LIVE), folder.path(ASIDE)).expect("copy");
                    fs::write(folder.path(ROLLBACK_READY), "rolling-back previous").expect("ready");
                    fs::write(
                        folder.path(STATE),
                        state_for_the_staged_file(&folder, "unconfirmed previous"),
                    )
                    .expect("state");
                }
                let stops = StopsAt::new(operation);
                let first = begin(&stops, &folder.0, 1).await;
                if !stops.reached() {
                    assert_eq!(first, expired_as(FIRST_NOT_APPLIED), "{cut_short}");
                    break;
                }
                let case = format!("cut short: {cut_short}, stopped at {operation}: {first:?}");

                // Whatever the stop left, the books are the old ones and nothing waits to be
                // confirmed as a restore; starting again, as often as it takes, settles it.
                assert_eq!(notes_in(&folder.path(LIVE)).await, old, "{case}");
                let second = begin(&QUICK, &folder.0, 1).await;
                assert!(
                    matches!(second, Ok(Outcome::Expired(_)) | Ok(Outcome::None)),
                    "{case}: then {second:?}"
                );
                // Told about the file unless the first start had already set it aside.
                if folder.path(FIRST_NOT_APPLIED).exists() && first.is_err() {
                    assert!(
                        second == expired_as(FIRST_NOT_APPLIED) || second == Ok(Outcome::None),
                        "{case}"
                    );
                }
                assert_eq!(
                    begin(&QUICK, &folder.0, 1).await,
                    Ok(Outcome::None),
                    "{case}"
                );
                assert!(!folder.path(PENDING).exists(), "{case}");
                assert!(!folder.path(STATE).exists(), "{case}");
                assert!(!folder.path(ROLLBACK_READY).exists(), "{case}");
                assert!(folder.path(FIRST_NOT_APPLIED).exists(), "{case}");
                assert_eq!(notes_in(&folder.path(LIVE)).await, old, "{case}");
            }
        }
    }

    #[sqlx::test]
    async fn a_progress_file_that_cannot_be_understood_stops_the_startup() {
        let folder = Folder::new("garbled");
        database(&folder.path(LIVE), &["old"]).await;
        stage(&folder).await;
        fs::write(folder.path(STATE), b"???").expect("state");

        assert!(begin(&QUICK, &folder.0, 1).await.is_err());

        assert_eq!(folder.names(), [LIVE, PENDING, STATE]);
    }

    /// The disk, except that nothing new can be written, as when it is full.
    struct Full;

    impl Files for Full {
        fn exists(&self, path: &Path) -> io::Result<bool> {
            QUICK.exists(path)
        }
        fn remove(&self, path: &Path) -> io::Result<()> {
            QUICK.remove(path)
        }
        fn rename(&self, from: &Path, to: &Path) -> io::Result<()> {
            QUICK.rename(from, to)
        }
        fn write(&self, _path: &Path, _contents: &str) -> io::Result<()> {
            Err(io::Error::other("no space left on device"))
        }
        fn stamp(&self, path: &Path) -> io::Result<Option<Stamp>> {
            QUICK.stamp(path)
        }
        fn read(&self, path: &Path) -> io::Result<Option<String>> {
            QUICK.read(path)
        }
    }

    #[sqlx::test]
    async fn a_backup_can_be_rejected_when_the_disk_is_full() {
        let folder = Folder::new("full");
        let old = old_database(&folder, Left::Clean).await;
        stage(&folder).await;
        assert_eq!(begin(&QUICK, &folder.0, 1).await, Ok(Outcome::Applied));

        // Nothing has to be written to record the rejection or to carry it out.
        assert_eq!(reject(&Full, &folder.0), Ok(true));

        assert_eq!(folder.names(), [LIVE]);
        assert_eq!(notes_in(&folder.path(LIVE)).await, old);
    }

    #[sqlx::test]
    async fn asking_twice_at_startup_does_not_copy_the_backup_over_the_kept_data() {
        let folder = Folder::new("twice");
        let old = old_database(&folder, Left::Clean).await;
        stage(&folder).await;
        assert_eq!(begin(&QUICK, &folder.0, 1).await, Ok(Outcome::Applied));

        // The page reloaded and asked again.
        assert_eq!(begin(&QUICK, &folder.0, 1).await, Ok(Outcome::Applied));

        assert_eq!(notes_in(&folder.path(ASIDE)).await, old);
        assert_eq!(reject(&QUICK, &folder.0), Ok(true));
        assert_eq!(notes_in(&folder.path(LIVE)).await, old);
    }

    #[sqlx::test]
    async fn a_restored_database_that_has_gone_missing_is_never_confirmed_as_empty_books() {
        let folder = Folder::new("live-gone");
        let old = old_database(&folder, Left::Clean).await;
        stage(&folder).await;
        assert_eq!(begin(&QUICK, &folder.0, 1).await, Ok(Outcome::Applied));
        fs::remove_file(folder.path(LIVE)).expect("remove");

        // Not "applied": opening now would create an empty database and confirm it.
        assert_eq!(begin(&QUICK, &folder.0, 1).await, Ok(Outcome::RolledBack));

        assert_eq!(folder.names(), [LIVE]);
        assert_eq!(notes_in(&folder.path(LIVE)).await, old);
    }

    #[sqlx::test]
    async fn a_kept_copy_is_put_back_when_the_database_file_has_gone() {
        let folder = Folder::new("only-aside");
        let old = old_database(&folder, Left::Clean).await;
        stage(&folder).await;
        assert_eq!(begin(&QUICK, &folder.0, 1).await, Ok(Outcome::Applied));
        // Confirmed, but the kept copy was not cleared away; later the database file vanished.
        confirm(&StopsAt::new(3), &folder.0).expect("confirm");
        fs::remove_file(folder.path(LIVE)).expect("remove");
        fs::write(
            with_suffix(&folder.path(LIVE), "-wal"),
            b"the lost database's",
        )
        .expect("side");

        assert_eq!(
            begin(&QUICK, &folder.0, 1).await,
            Ok(Outcome::Recovered(None))
        );

        // What the lost database left is kept, intact, in case its main file turns up.
        let orphaned_wal = "invoice-orphaned.db-wal";
        assert_eq!(folder.names(), [orphaned_wal, LIVE]);
        assert_eq!(
            fs::read(folder.path(orphaned_wal)).expect("read"),
            b"the lost database's"
        );
        assert_eq!(notes_in(&folder.path(LIVE)).await, old);
        assert_eq!(begin(&QUICK, &folder.0, 1).await, Ok(Outcome::None));
    }

    #[sqlx::test]
    async fn a_kept_copy_is_never_cleared_to_make_way_for_a_staged_backup() {
        for state in ["for this file", "does not say", "none"] {
            let folder = Folder::new("staged-live-gone");
            let old = old_database(&folder, Left::Clean).await;
            stage(&folder).await;
            // An earlier launch copied the old data aside and stopped before the
            // swap; then the live file went missing.
            fs::copy(folder.path(LIVE), folder.path(ASIDE)).expect("kept copy");
            match state {
                "for this file" => fs::write(
                    folder.path(STATE),
                    state_for_the_staged_file(&folder, "unconfirmed previous"),
                )
                .expect("state"),
                // As 0.5.0 and 0.5.1 wrote it.
                "does not say" => {
                    fs::write(folder.path(STATE), "unconfirmed previous").expect("state")
                }
                _ => {}
            }
            fs::remove_file(folder.path(LIVE)).expect("remove");

            let first = begin(&QUICK, &folder.0, 1).await;
            assert_eq!(first, Ok(Outcome::Applied), "{state}");

            // The kept copy is still there, and rejecting the backup returns to it.
            assert_eq!(notes_in(&folder.path(ASIDE)).await, old);
            assert_eq!(reject(&QUICK, &folder.0), Ok(true));
            assert_eq!(folder.names(), [LIVE]);
            assert_eq!(notes_in(&folder.path(LIVE)).await, old);
        }
    }

    #[sqlx::test]
    async fn losing_both_databases_mid_restore_is_reported_not_passed_over() {
        let folder = Folder::new("both-gone");
        old_database(&folder, Left::Clean).await;
        stage(&folder).await;
        assert_eq!(begin(&QUICK, &folder.0, 1).await, Ok(Outcome::Applied));
        fs::remove_file(folder.path(LIVE)).expect("remove");
        fs::remove_file(folder.path(ASIDE)).expect("remove");

        assert_eq!(begin(&QUICK, &folder.0, 1).await, Ok(Outcome::Missing));

        assert!(folder.names().is_empty());
        assert_eq!(begin(&QUICK, &folder.0, 1).await, Ok(Outcome::None));
    }

    /// Stop the swap at each operation in turn (a failed check counts), then
    /// start again with nothing failing, and confirm or reject the backup.
    /// The books must end up exactly the restored ones or exactly the old
    /// ones, however the old database had been left.
    #[sqlx::test]
    async fn stopping_anywhere_in_the_swap_leaves_whole_books() {
        for left in EVERY_WAY_LEFT {
            for accept in [true, false] {
                for operation in 1.. {
                    let folder = Folder::new("swap-stops");
                    let old = old_database(&folder, left).await;
                    stage(&folder).await;
                    let label = format!("{left:?}, stopped at {operation}, accept {accept}");

                    let stops = StopsAt::new(operation);
                    let first = begin(&stops, &folder.0, 1).await;
                    if !stops.reached() {
                        assert_eq!(first, Ok(Outcome::Applied), "{label}");
                        break; // every operation has had its turn
                    }

                    assert_eq!(
                        begin(&QUICK, &folder.0, 1).await,
                        Ok(Outcome::Applied),
                        "{label}"
                    );
                    if accept {
                        confirm(&QUICK, &folder.0).expect("confirm");
                    } else {
                        assert_eq!(reject(&QUICK, &folder.0), Ok(true), "{label}");
                    }
                    assert_eq!(
                        begin(&QUICK, &folder.0, 1).await,
                        Ok(Outcome::None),
                        "{label}"
                    );
                    assert_eq!(folder.names(), [LIVE], "{label}");
                    let expected: Vec<String> = match accept {
                        true => NEW.iter().map(|note| note.to_string()).collect(),
                        false => old,
                    };
                    assert_eq!(notes_in(&folder.path(LIVE)).await, expected, "{label}");
                }
            }
        }
    }

    /// Stop a rejection at each operation in turn. The next launch must end
    /// with the old books whole, and once the rollback has been recorded it
    /// must finish it without being asked.
    #[sqlx::test]
    async fn stopping_anywhere_in_a_rejection_still_ends_with_the_old_books() {
        for operation in 1.. {
            let folder = Folder::new("reject-stops");
            let old = old_database(&folder, Left::ChangesInWal).await;
            stage(&folder).await;
            assert_eq!(begin(&QUICK, &folder.0, 1).await, Ok(Outcome::Applied));
            for side in SIDES {
                fs::write(with_suffix(&folder.path(LIVE), side), b"the backup's").expect("side");
            }

            let stops = StopsAt::new(operation);
            let first = reject(&stops, &folder.0);
            if !stops.reached() {
                assert_eq!(first, Ok(true));
                break;
            }
            // A step with a fallback (recording the rejection) can fail and the
            // rejection still go through. Otherwise the next launch settles it.
            if first != Ok(true) {
                assert!(first.is_err(), "stopped at {operation}");
                let recorded = fs::read_to_string(folder.path(STATE)).ok();

                match begin(&QUICK, &folder.0, 1).await.expect("next launch") {
                    Outcome::RolledBack => {}
                    Outcome::Applied => {
                        // Stopped before the rollback was recorded: the backup is tried again.
                        assert!(
                            recorded.is_some_and(|text| text.starts_with("unconfirmed previous "))
                        );
                        assert_eq!(reject(&QUICK, &folder.0), Ok(true));
                    }
                    Outcome::None => {
                        // Stopped at the very last step, with the old books already back.
                        assert_eq!(recorded, None, "stopped at {operation}");
                    }
                    other => panic!("stopped at {operation}: {other:?}"),
                }
            }
            assert_eq!(begin(&QUICK, &folder.0, 1).await, Ok(Outcome::None));
            assert_eq!(folder.names(), [LIVE], "stopped at {operation}");
            assert_eq!(
                notes_in(&folder.path(LIVE)).await,
                old,
                "stopped at {operation}"
            );
        }
    }

    #[sqlx::test]
    async fn a_staged_restore_can_be_withdrawn() {
        let folder = Folder::new("cancel");
        database(&folder.path(LIVE), &["old"]).await;
        stage(&folder).await;
        fs::write(folder.path(STAGING), b"half a backup").expect("staging");

        cancel_staged(&QUICK, &folder.0).expect("cancel");

        assert_eq!(folder.names(), [LIVE]);
        assert_eq!(begin(&QUICK, &folder.0, 1).await, Ok(Outcome::None));
        // And when it cannot be, the caller is told.
        stage(&folder).await;
        assert!(cancel_staged(&StopsAt::new(2), &folder.0).is_err());
        assert_eq!(folder.names(), [LIVE, PENDING]);
    }
}
