//! Copies of the live database: the dated daily backups and the safety copy
//! made before a restore.
//!
//! This runs natively rather than through the webview's filesystem plugin
//! because that plugin only reaches folders inside its allowed scope. A backup
//! folder the person picked on another drive is in scope only until the app
//! restarts, after which moving a finished copy into place would be refused.

use sqlx::{Pool, Sqlite};
use std::fs;
use std::path::{Path, PathBuf};
use tauri::async_runtime::Mutex;
use tauri::State;
use tauri_plugin_sql::{DbInstances, DbPool};

/// `invoice-backup-YYYY-MM-DD.db`: one per day, pruned to the newest few.
const DATED_BACKUP: &str = "invoice-backup-####-##-##.db";
/// `invoice-before-restore-YYYY-MM-DD-HHMMSS.db`: never overwritten or pruned.
/// If that name is taken (the clock can show the same second twice), the copy
/// is written as `…-HHMMSS-2.db`, `-3` and so on.
const SAFETY_COPY: &str = "invoice-before-restore-####-##-##-######.db";
/// How many names to try for one safety copy before giving up.
const SAFETY_COPY_NAMES: u32 = 99;

/// One copy at a time. Lock & Save backs up in the background and Back up now
/// can be clicked while it runs; two copies of the same day share one
/// in-progress file.
#[derive(Default)]
pub struct CopyLock(Mutex<()>);

/// Whether `name` is `pattern` with a digit wherever the pattern has `#`.
fn matches_pattern(name: &str, pattern: &str) -> bool {
    name.len() == pattern.len()
        && name
            .bytes()
            .zip(pattern.bytes())
            .all(|(actual, expected)| match expected {
                b'#' => actual.is_ascii_digit(),
                _ => actual == expected,
            })
}

/// A dated backup's name, with a date that exists in the calendar.
fn is_dated_backup(name: &str) -> bool {
    if !matches_pattern(name, DATED_BACKUP) {
        return false;
    }
    let number = |from: usize, to: usize| name[from..to].parse::<u32>().unwrap_or(0);
    let start = "invoice-backup-".len();
    let (year, month, day) = (
        number(start, start + 4),
        number(start + 5, start + 7),
        number(start + 8, start + 10),
    );
    let leap = year % 4 == 0 && (year % 100 != 0 || year % 400 == 0);
    let days_in_month = match month {
        1 | 3 | 5 | 7 | 8 | 10 | 12 => 31,
        4 | 6 | 9 | 11 => 30,
        2 if leap => 29,
        2 => 28,
        _ => return false,
    };
    (1..=days_in_month).contains(&day)
}

fn existing_folder(dir: &str) -> Result<&Path, String> {
    let path = Path::new(dir);
    if !path.is_absolute() || !path.is_dir() {
        return Err(format!(
            "The folder {dir} does not exist or cannot be opened."
        ));
    }
    Ok(path)
}

/// Dated backup files in `dir`, oldest first (the names sort by date). A
/// folder that happens to have such a name is not a backup.
fn dated_backups(dir: &Path) -> Result<Vec<String>, String> {
    let mut names: Vec<String> = fs::read_dir(dir)
        .map_err(|error| format!("Could not read the folder {}: {error}", dir.display()))?
        .filter_map(|entry| {
            let entry = entry.ok()?;
            entry.file_type().ok()?.is_file().then_some(())?;
            entry.file_name().into_string().ok()
        })
        .filter(|name| is_dated_backup(name))
        .collect();
    names.sort();
    Ok(names)
}

/// Put the finished safety copy at `partial` under a name no file has yet,
/// and return that name. It never replaces a file: if `file_name` is taken it
/// tries `…-2.db`, `…-3.db` and so on.
///
/// A hard link gives the copy its name in one step, complete or not at all.
/// Where the drive has no hard links (exFAT, FAT), the name is claimed with an
/// empty file first and the copy moved over that.
fn publish_safety_copy(dir: &Path, partial: &Path, file_name: &str) -> Result<String, String> {
    let stem = file_name.trim_end_matches(".db");
    for attempt in 1..=SAFETY_COPY_NAMES {
        let name = match attempt {
            1 => file_name.to_string(),
            _ => format!("{stem}-{attempt}.db"),
        };
        let destination = dir.join(&name);
        match fs::hard_link(partial, &destination) {
            Ok(()) => {
                let _ = fs::remove_file(partial);
                return Ok(name);
            }
            Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => continue,
            Err(_) => {} // no hard links here: claim the name instead
        }
        match fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&destination)
        {
            Ok(_) => {}
            Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => continue,
            Err(error) => {
                return Err(format!(
                    "Could not create {name} in {}: {error}",
                    dir.display()
                ))
            }
        }
        return match fs::rename(partial, &destination) {
            Ok(()) => Ok(name),
            Err(error) => {
                let _ = fs::remove_file(&destination); // the empty file that claimed the name
                Err(format!("Could not put the finished copy in place: {error}"))
            }
        };
    }
    Err(format!(
        "Too many copies named like {file_name} already exist."
    ))
}

/// Write a consistent copy of the database into `dir` and return its path.
///
/// The copy is made under an in-progress name and only then moved into place.
/// A dated backup replaces the one already made that day, which survives,
/// untouched, unless and until a complete new copy takes its place; with
/// `keep_dated`, older dated backups beyond that many are then removed, never
/// the one just written. A safety copy never replaces anything: if its name is
/// taken it is given the next free one.
async fn copy_database(
    pool: &Pool<Sqlite>,
    dir: &Path,
    file_name: &str,
    keep_dated: Option<usize>,
) -> Result<PathBuf, String> {
    let safety_copy = matches_pattern(file_name, SAFETY_COPY);
    if !is_dated_backup(file_name) && !safety_copy {
        return Err(format!("{file_name} is not a backup file name."));
    }
    let partial = dir.join(format!("{}.partial.db", file_name.trim_end_matches(".db")));
    if partial.exists() {
        // Left by a copy that was interrupted. VACUUM INTO will not overwrite it.
        fs::remove_file(&partial)
            .map_err(|error| format!("Could not clear an unfinished copy: {error}"))?;
    }
    let partial_text = partial
        .to_str()
        .ok_or_else(|| "The backup folder's path cannot be used.".to_string())?;
    if let Err(error) = sqlx::query("VACUUM INTO ?")
        .bind(partial_text)
        .execute(pool)
        .await
    {
        let _ = fs::remove_file(&partial);
        return Err(error.to_string());
    }
    let published = match safety_copy {
        true => publish_safety_copy(dir, &partial, file_name),
        false => fs::rename(&partial, dir.join(file_name))
            .map(|()| file_name.to_string())
            .map_err(|error| format!("Could not put the finished copy in place: {error}")),
    };
    let final_name = match published {
        Ok(name) => name,
        Err(error) => {
            let _ = fs::remove_file(&partial);
            return Err(error);
        }
    };
    let destination = dir.join(&final_name);
    if let Some(keep) = keep_dated {
        // Best effort: the new backup is already safely in place. It is kept
        // whatever its date, so a clock that was set back cannot remove it.
        if let Ok(names) = dated_backups(dir) {
            let others: Vec<&String> = names.iter().filter(|name| **name != final_name).collect();
            let surplus = others.len().saturating_sub(keep.saturating_sub(1));
            for name in others.into_iter().take(surplus) {
                let _ = fs::remove_file(dir.join(name));
            }
        }
    }
    Ok(destination)
}

/// Copy the loaded database `db` into `dir` as `file_name` (see `copy_database`).
#[tauri::command]
pub async fn copy_sqlite_database(
    db_instances: State<'_, DbInstances>,
    lock: State<'_, CopyLock>,
    db: String,
    dir: String,
    file_name: String,
    keep_dated: Option<usize>,
) -> Result<String, String> {
    let _one_at_a_time = lock.0.lock().await;
    let folder = existing_folder(&dir)?;
    // Only long enough to take a handle: the copy can be slow on a slow drive,
    // and holding the list of open databases would keep other calls waiting.
    let pool = match db_instances.0.read().await.get(&db) {
        Some(DbPool::Sqlite(pool)) => pool.clone(),
        _ => return Err(format!("SQLite database {db} is not loaded.")),
    };
    let path = copy_database(&pool, folder, &file_name, keep_dated).await?;
    Ok(path.to_string_lossy().into_owned())
}

/// Names of the dated backups in `dir`, oldest first.
///
/// Never on the main thread (a command that is not `async` runs there):
/// reading Downloads for the first time makes macOS ask the person for
/// permission, and the window cannot show or answer that while the main
/// thread waits for the folder to be read.
#[tauri::command]
pub async fn list_dated_backups(dir: String) -> Result<Vec<String>, String> {
    tauri::async_runtime::spawn_blocking(move || dated_backups(existing_folder(&dir)?))
        .await
        .map_err(|error| error.to_string())?
}

#[cfg(test)]
mod tests {
    use super::{copy_database, dated_backups, is_dated_backup, matches_pattern, SAFETY_COPY};
    use sqlx::sqlite::SqliteConnectOptions;
    use sqlx::{Row, SqlitePool};
    use std::fs;
    use std::path::{Path, PathBuf};

    /// A fresh, empty folder for one test, removed when the guard drops.
    struct Folder(PathBuf);

    impl Folder {
        fn new(name: &str) -> Self {
            let path = std::env::temp_dir()
                .join(format!("invoice-backup-test-{name}-{}", std::process::id()));
            let _ = fs::remove_dir_all(&path);
            fs::create_dir_all(&path).expect("create test folder");
            Self(path)
        }
    }

    impl Drop for Folder {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    async fn with_note(pool: &SqlitePool, note: &str) {
        sqlx::query("CREATE TABLE IF NOT EXISTS notes (text TEXT NOT NULL)")
            .execute(pool)
            .await
            .expect("create table");
        sqlx::query("DELETE FROM notes")
            .execute(pool)
            .await
            .expect("clear");
        sqlx::query("INSERT INTO notes (text) VALUES (?)")
            .bind(note)
            .execute(pool)
            .await
            .expect("insert");
    }

    async fn note_in(file: &Path) -> String {
        let copy = SqlitePool::connect_with(SqliteConnectOptions::new().filename(file))
            .await
            .expect("open the copy");
        let check: String = sqlx::query("PRAGMA integrity_check")
            .fetch_one(&copy)
            .await
            .expect("integrity check")
            .get(0);
        assert_eq!(check, "ok");
        let note: String = sqlx::query("SELECT text FROM notes")
            .fetch_one(&copy)
            .await
            .expect("read the copy")
            .get(0);
        copy.close().await;
        note
    }

    fn names(dir: &Path) -> Vec<String> {
        let mut names: Vec<String> = fs::read_dir(dir)
            .expect("read folder")
            .map(|entry| {
                entry
                    .expect("entry")
                    .file_name()
                    .into_string()
                    .expect("name")
            })
            .collect();
        names.sort();
        names
    }

    const TODAY: &str = "invoice-backup-2026-12-13.db";

    #[test]
    fn only_the_apps_own_backup_names_are_accepted() {
        assert!(is_dated_backup(TODAY));
        assert!(is_dated_backup("invoice-backup-2028-02-29.db")); // a leap year
        assert!(matches_pattern(
            "invoice-before-restore-2026-12-13-141502.db",
            SAFETY_COPY
        ));
        for name in [
            "invoice.db",
            "invoice-backup-2026-12-13.partial.db",
            "invoice-backup-2026-12-1x.db",
            "../invoice-backup-2026-12-13.db",
            "invoice-backup-2026-12-13.db.exe",
            "invoice-backup-2026-13-01.db",
            "invoice-backup-2026-00-10.db",
            "invoice-backup-2026-12-32.db",
            "invoice-backup-2026-12-00.db",
            "invoice-backup-2026-02-30.db",
            "invoice-backup-2026-02-29.db",
            "invoice-backup-2026-04-31.db",
            "invoice-before-restore.db",
        ] {
            assert!(!is_dated_backup(name), "{name}");
            assert!(!matches_pattern(name, SAFETY_COPY), "{name}");
        }
    }

    #[sqlx::test]
    async fn writes_a_valid_copy_and_leaves_nothing_else_behind(pool: SqlitePool) {
        let folder = Folder::new("writes");
        with_note(&pool, "first").await;

        let path = copy_database(&pool, &folder.0, TODAY, None)
            .await
            .expect("copy");

        assert_eq!(path, folder.0.join(TODAY));
        assert_eq!(names(&folder.0), [TODAY]);
        assert_eq!(note_in(&path).await, "first");
    }

    #[sqlx::test]
    async fn a_second_copy_the_same_day_replaces_the_first(pool: SqlitePool) {
        let folder = Folder::new("replaces");
        with_note(&pool, "morning").await;
        copy_database(&pool, &folder.0, TODAY, None)
            .await
            .expect("first copy");
        with_note(&pool, "afternoon").await;

        let path = copy_database(&pool, &folder.0, TODAY, None)
            .await
            .expect("second copy");

        assert_eq!(names(&folder.0), [TODAY]);
        assert_eq!(note_in(&path).await, "afternoon");
    }

    #[sqlx::test]
    async fn an_unfinished_copy_from_before_is_cleared(pool: SqlitePool) {
        let folder = Folder::new("unfinished");
        fs::write(
            folder.0.join("invoice-backup-2026-12-13.partial.db"),
            b"half a file",
        )
        .expect("leftover");
        with_note(&pool, "whole").await;

        let path = copy_database(&pool, &folder.0, TODAY, None)
            .await
            .expect("copy");

        assert_eq!(names(&folder.0), [TODAY]);
        assert_eq!(note_in(&path).await, "whole");
    }

    #[sqlx::test]
    async fn a_failed_copy_leaves_the_existing_backup_untouched(pool: SqlitePool) {
        let folder = Folder::new("failed");
        with_note(&pool, "good").await;
        let path = copy_database(&pool, &folder.0, TODAY, None)
            .await
            .expect("first copy");
        let before = fs::read(&path).expect("read backup");

        // The database goes away, as it did when a restore check closed every pool.
        pool.close().await;
        let error = copy_database(&pool, &folder.0, TODAY, None)
            .await
            .expect_err("copy must fail");

        assert!(error.contains("closed pool"), "{error}");
        assert_eq!(names(&folder.0), [TODAY]);
        assert_eq!(fs::read(&path).expect("read backup"), before);
    }

    #[sqlx::test]
    async fn refuses_any_other_file_name(pool: SqlitePool) {
        let folder = Folder::new("names");
        with_note(&pool, "x").await;
        for name in ["invoice.db", "../invoice-backup-2026-12-13.db", "notes.txt"] {
            let error = copy_database(&pool, &folder.0, name, None)
                .await
                .expect_err("must refuse");
            assert!(error.contains("is not a backup file name"), "{error}");
        }
        assert!(names(&folder.0).is_empty());
    }

    #[sqlx::test]
    async fn keeps_the_newest_dated_backups_and_never_prunes_safety_copies(pool: SqlitePool) {
        let folder = Folder::new("prune");
        with_note(&pool, "x").await;
        for day in 1..=5 {
            fs::write(
                folder.0.join(format!("invoice-backup-2026-12-0{day}.db")),
                b"old",
            )
            .expect("old backup");
        }
        let safety = "invoice-before-restore-2026-11-01-090000.db";
        fs::write(folder.0.join(safety), b"safety").expect("safety copy");
        fs::write(folder.0.join("unrelated.db"), b"other").expect("other file");

        copy_database(&pool, &folder.0, TODAY, Some(3))
            .await
            .expect("copy");

        assert_eq!(
            names(&folder.0),
            [
                "invoice-backup-2026-12-04.db",
                "invoice-backup-2026-12-05.db",
                TODAY,
                safety,
                "unrelated.db",
            ]
        );
        assert_eq!(
            dated_backups(&folder.0).expect("list"),
            [
                "invoice-backup-2026-12-04.db",
                "invoice-backup-2026-12-05.db",
                TODAY,
            ]
        );
    }

    #[sqlx::test]
    async fn a_backup_dated_before_the_others_is_not_pruned_as_it_is_made(pool: SqlitePool) {
        let folder = Folder::new("clock");
        with_note(&pool, "today").await;
        // The clock was ahead when these were made, and has since been corrected.
        for day in 20..=23 {
            fs::write(
                folder.0.join(format!("invoice-backup-2026-12-{day}.db")),
                b"later",
            )
            .expect("later backup");
        }

        let path = copy_database(&pool, &folder.0, TODAY, Some(3))
            .await
            .expect("copy");

        assert_eq!(
            names(&folder.0),
            [
                TODAY,
                "invoice-backup-2026-12-22.db",
                "invoice-backup-2026-12-23.db",
            ]
        );
        assert_eq!(note_in(&path).await, "today");
    }

    #[sqlx::test]
    async fn pruning_counts_and_removes_only_real_backup_files(pool: SqlitePool) {
        let folder = Folder::new("prune-files");
        with_note(&pool, "x").await;
        fs::create_dir(folder.0.join("invoice-backup-2026-12-01.db")).expect("a folder");
        fs::write(folder.0.join("invoice-backup-2026-13-45.db"), b"not a date").expect("file");
        fs::write(folder.0.join("invoice-backup-2026-12-02.db"), b"old").expect("old backup");

        copy_database(&pool, &folder.0, TODAY, Some(2))
            .await
            .expect("copy");

        assert_eq!(
            names(&folder.0),
            [
                "invoice-backup-2026-12-01.db",
                "invoice-backup-2026-12-02.db",
                TODAY,
                "invoice-backup-2026-13-45.db",
            ]
        );
        assert_eq!(
            dated_backups(&folder.0).expect("list"),
            ["invoice-backup-2026-12-02.db", TODAY]
        );
    }

    #[sqlx::test]
    async fn writes_a_safety_copy_beside_the_dated_backups(pool: SqlitePool) {
        let folder = Folder::new("safety");
        with_note(&pool, "before restore").await;
        let name = "invoice-before-restore-2026-12-13-141502.db";

        let path = copy_database(&pool, &folder.0, name, None)
            .await
            .expect("copy");

        assert_eq!(names(&folder.0), [name]);
        assert_eq!(note_in(&path).await, "before restore");
    }

    #[sqlx::test]
    async fn a_safety_copy_never_replaces_an_earlier_one(pool: SqlitePool) {
        let folder = Folder::new("safety-twice");
        let name = "invoice-before-restore-2026-12-13-141502.db";
        with_note(&pool, "first restore").await;
        let first = copy_database(&pool, &folder.0, name, None)
            .await
            .expect("first copy");
        with_note(&pool, "second restore").await;

        // The same second again, as when the clock goes back an hour.
        let second = copy_database(&pool, &folder.0, name, None)
            .await
            .expect("second copy");
        let third = copy_database(&pool, &folder.0, name, None)
            .await
            .expect("third copy");

        assert_eq!(
            names(&folder.0),
            [
                "invoice-before-restore-2026-12-13-141502-2.db",
                "invoice-before-restore-2026-12-13-141502-3.db",
                name,
            ]
        );
        assert_eq!(note_in(&first).await, "first restore");
        assert_eq!(note_in(&second).await, "second restore");
        assert_eq!(note_in(&third).await, "second restore");
    }

    #[sqlx::test]
    async fn a_safety_copy_that_fails_leaves_no_empty_file_behind(pool: SqlitePool) {
        let folder = Folder::new("safety-fails");
        with_note(&pool, "x").await;
        pool.close().await;

        copy_database(
            &pool,
            &folder.0,
            "invoice-before-restore-2026-12-13-141502.db",
            None,
        )
        .await
        .expect_err("copy must fail");

        assert!(names(&folder.0).is_empty());
    }
}
