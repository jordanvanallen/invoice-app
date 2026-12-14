//! Printing a report through the system's PDF viewer.
//!
//! The Mac webview's own print does not repeat a table's column headings on
//! the pages a long table continues onto. The PDF the app generates does, so
//! on a Mac Print writes that PDF to a temporary folder and opens it in the
//! PDF viewer (Preview, unless the person chose another), to be printed there.
//!
//! Every printout gets a folder of its own, so the viewer always opens the
//! report just asked for and never a window it already had on an older one,
//! while the window title stays the plain file name.

use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU32, Ordering};
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use tauri::AppHandle;
use tauri_plugin_opener::OpenerExt;

/// Under the system's temporary folder.
const FOLDER: &str = "Invoice Maker Print";
/// Printouts older than this are removed the next time something is printed.
const KEPT_FOR: Duration = Duration::from_secs(24 * 60 * 60);
const LONGEST_NAME: usize = 120;

static SEQUENCE: AtomicU32 = AtomicU32::new(0);

/// A file name and nothing else: no folders, no hidden file, ends in `.pdf`.
fn is_plain_pdf_name(name: &str) -> bool {
    name.len() > ".pdf".len()
        && name.len() <= LONGEST_NAME
        && name.ends_with(".pdf")
        && !name.starts_with('.')
        && name
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.' | ' '))
}

/// A folder this module made: `<milliseconds>-<sequence>`.
fn is_printout_folder(name: &str) -> bool {
    match name.split_once('-') {
        Some((stamp, sequence)) => {
            let digits = |part: &str| !part.is_empty() && part.bytes().all(|b| b.is_ascii_digit());
            digits(stamp) && digits(sequence)
        }
        None => false,
    }
}

fn create_private_folder(path: &Path) -> std::io::Result<()> {
    let mut builder = fs::DirBuilder::new();
    #[cfg(unix)]
    {
        use std::os::unix::fs::DirBuilderExt;
        builder.mode(0o700); // the reports hold the business's figures
    }
    builder.create(path)
}

/// Remove printouts older than a day. Only folders this module made, and only
/// the PDFs in them: anything else is left where it is. Nothing here is worth
/// failing a print over, so every error is passed by.
fn remove_old_printouts(root: &Path, now: SystemTime) {
    let Ok(entries) = fs::read_dir(root) else {
        return;
    };
    for entry in entries.flatten() {
        let name = entry.file_name();
        let Some(name) = name.to_str() else { continue };
        let Ok(details) = fs::symlink_metadata(entry.path()) else {
            continue;
        };
        if !details.is_dir() || !is_printout_folder(name) {
            continue;
        }
        let old = details
            .modified()
            .ok()
            .and_then(|modified| now.duration_since(modified).ok())
            .is_some_and(|age| age > KEPT_FOR);
        if !old {
            continue;
        }
        if let Ok(files) = fs::read_dir(entry.path()) {
            for file in files.flatten() {
                let is_pdf = file.file_name().to_str().is_some_and(is_plain_pdf_name);
                let is_file = fs::symlink_metadata(file.path()).is_ok_and(|d| d.is_file());
                if is_pdf && is_file {
                    let _ = fs::remove_file(file.path());
                }
            }
        }
        let _ = fs::remove_dir(entry.path()); // only if it is now empty
    }
}

/// Write the PDF into a new folder under `root` and return where it is.
fn write_for_printing(
    root: &Path,
    file_name: &str,
    bytes: &[u8],
    now: SystemTime,
) -> Result<PathBuf, String> {
    if !is_plain_pdf_name(file_name) {
        return Err(format!("“{file_name}” cannot be used as a PDF file name"));
    }
    if !bytes.starts_with(b"%PDF-") {
        return Err("The report did not come out as a PDF".to_string());
    }
    if !root.is_dir() {
        create_private_folder(root).map_err(|error| error.to_string())?;
    }
    remove_old_printouts(root, now);
    let stamp = now
        .duration_since(UNIX_EPOCH)
        .map(|since| since.as_millis())
        .unwrap_or(0);
    let folder = root.join(format!(
        "{stamp}-{}",
        SEQUENCE.fetch_add(1, Ordering::Relaxed)
    ));
    create_private_folder(&folder).map_err(|error| error.to_string())?;
    let path = folder.join(file_name);
    fs::write(&path, bytes).map_err(|error| error.to_string())?;
    Ok(path)
}

/// Write a report's PDF to a temporary folder and open it in the PDF viewer.
#[tauri::command]
pub async fn open_pdf_for_printing(
    app: AppHandle,
    file_name: String,
    bytes: Vec<u8>,
) -> Result<(), String> {
    let path = tauri::async_runtime::spawn_blocking(move || {
        write_for_printing(
            &std::env::temp_dir().join(FOLDER),
            &file_name,
            &bytes,
            SystemTime::now(),
        )
    })
    .await
    .map_err(|error| error.to_string())??;
    app.opener()
        .open_path(path.to_string_lossy().into_owned(), None::<String>)
        .map_err(|error| error.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    const PDF: &[u8] = b"%PDF-1.3\nreport";

    struct Folder(PathBuf);

    impl Folder {
        fn new(name: &str) -> Self {
            static COUNT: AtomicU32 = AtomicU32::new(0);
            let path = std::env::temp_dir().join(format!(
                "invoice-print-test-{}-{}-{name}",
                std::process::id(),
                COUNT.fetch_add(1, Ordering::Relaxed)
            ));
            fs::create_dir_all(&path).expect("test folder");
            Folder(path)
        }

        fn root(&self) -> PathBuf {
            self.0.join(FOLDER)
        }
    }

    impl Drop for Folder {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    #[test]
    fn the_pdf_is_written_under_its_own_name_in_a_folder_of_its_own() {
        let folder = Folder::new("write");
        let now = SystemTime::now();
        let first = write_for_printing(&folder.root(), "Year-End-Report-2026.pdf", PDF, now)
            .expect("first printout");
        let second = write_for_printing(&folder.root(), "Year-End-Report-2026.pdf", PDF, now)
            .expect("second printout");

        assert_eq!(first.file_name().unwrap(), "Year-End-Report-2026.pdf");
        assert_eq!(fs::read(&first).unwrap(), PDF);
        assert_ne!(
            first, second,
            "printing again never reuses a file the viewer may have open"
        );
        assert!(first.starts_with(folder.root()));
    }

    #[test]
    fn a_name_that_is_not_a_plain_pdf_file_name_is_refused() {
        let folder = Folder::new("names");
        for name in [
            "../outside.pdf",
            "folder/report.pdf",
            "folder\\report.pdf",
            ".pdf",
            ".hidden.pdf",
            "report.db",
            "report",
            "",
        ] {
            let result = write_for_printing(&folder.root(), name, PDF, SystemTime::now());
            assert!(result.is_err(), "{name:?} should be refused");
        }
        assert!(
            !folder.root().exists(),
            "nothing is created for a refused name"
        );
    }

    #[test]
    fn anything_that_is_not_a_pdf_is_refused() {
        let folder = Folder::new("content");
        let result = write_for_printing(
            &folder.root(),
            "report.pdf",
            b"not a pdf",
            SystemTime::now(),
        );
        assert!(result.is_err());
        assert!(!folder.root().exists());
    }

    #[test]
    fn printouts_older_than_a_day_are_removed_and_everything_else_is_left() {
        let folder = Folder::new("prune");
        let earlier = SystemTime::now();
        let old = write_for_printing(&folder.root(), "Expense-Summary-All-Time.pdf", PDF, earlier)
            .expect("old printout");
        // Things this module did not make, which it must never remove.
        let stranger = folder.root().join("someone-elses-folder");
        fs::create_dir(&stranger).unwrap();
        fs::write(stranger.join("keep.pdf"), PDF).unwrap();
        let loose = folder.root().join("loose.pdf");
        fs::write(&loose, PDF).unwrap();
        let old_folder = old.parent().unwrap().to_path_buf();
        fs::write(old_folder.join("notes.txt"), "not a printout").unwrap();

        // An hour later: still there.
        let soon = earlier + Duration::from_secs(60 * 60);
        write_for_printing(&folder.root(), "Year-End-Report-2026.pdf", PDF, soon)
            .expect("printout an hour later");
        assert!(old.exists());

        // Two days later: the old PDF goes; a file it did not write keeps the folder.
        let later = earlier + Duration::from_secs(2 * 24 * 60 * 60);
        let newest = write_for_printing(&folder.root(), "Year-End-Report-2026.pdf", PDF, later)
            .expect("printout two days later");
        assert!(!old.exists());
        assert!(old_folder.join("notes.txt").exists());
        assert!(stranger.join("keep.pdf").exists());
        assert!(loose.exists());
        assert!(newest.exists());
    }

    #[test]
    fn only_folders_named_by_this_module_count_as_printouts() {
        assert!(is_printout_folder("1765650000000-0"));
        assert!(is_printout_folder("0-12"));
        for name in [
            "",
            "-",
            "abc-1",
            "1765650000000",
            "1765650000000-",
            "1-2-3",
            "1-x",
        ] {
            assert!(!is_printout_folder(name), "{name:?}");
        }
    }
}
