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
const SAFETY_COPY: &str = "invoice-before-restore-####-##-##-######.db";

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

fn is_dated_backup(name: &str) -> bool {
    matches_pattern(name, DATED_BACKUP)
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

/// Dated backups in `dir`, oldest first (the names sort by date).
fn dated_backups(dir: &Path) -> Result<Vec<String>, String> {
    let mut names: Vec<String> = fs::read_dir(dir)
        .map_err(|error| format!("Could not read the folder {}: {error}", dir.display()))?
        .filter_map(|entry| entry.ok()?.file_name().into_string().ok())
        .filter(|name| is_dated_backup(name))
        .collect();
    names.sort();
    Ok(names)
}

/// Write a consistent copy of the database to `dir/file_name` and return its
/// path. The copy is made under an in-progress name and only then moved into
/// place, so a file that already has that name survives, untouched, unless and
/// until a complete new copy replaces it. With `keep_dated`, older dated
/// backups beyond that many are then removed.
async fn copy_database(
    pool: &Pool<Sqlite>,
    dir: &Path,
    file_name: &str,
    keep_dated: Option<usize>,
) -> Result<PathBuf, String> {
    if !is_dated_backup(file_name) && !matches_pattern(file_name, SAFETY_COPY) {
        return Err(format!("{file_name} is not a backup file name."));
    }
    let destination = dir.join(file_name);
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
    if let Err(error) = fs::rename(&partial, &destination) {
        let _ = fs::remove_file(&partial);
        return Err(format!("Could not put the finished copy in place: {error}"));
    }
    if let Some(keep) = keep_dated {
        // Best effort: the new backup is already safely in place.
        if let Ok(names) = dated_backups(dir) {
            for name in names.iter().take(names.len().saturating_sub(keep)) {
                let _ = fs::remove_file(dir.join(name));
            }
        }
    }
    Ok(destination)
}

/// Copy the loaded database `db` to `dir/file_name` (see `copy_database`).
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
    let instances = db_instances.0.read().await;
    let Some(DbPool::Sqlite(pool)) = instances.get(&db) else {
        return Err(format!("SQLite database {db} is not loaded."));
    };
    let path = copy_database(pool, folder, &file_name, keep_dated).await?;
    Ok(path.to_string_lossy().into_owned())
}

/// Names of the dated backups in `dir`, oldest first.
#[tauri::command]
pub fn list_dated_backups(dir: String) -> Result<Vec<String>, String> {
    dated_backups(existing_folder(&dir)?)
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
}
