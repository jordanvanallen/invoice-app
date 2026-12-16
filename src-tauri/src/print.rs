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
use std::io::ErrorKind;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicU32, Ordering};
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use tauri::ipc::{InvokeBody, Request};
use tauri::AppHandle;
use tauri_plugin_opener::OpenerExt;

/// Under the system's temporary folder.
const FOLDER: &str = "Invoice Maker Print";
/// Printouts older than this are removed the next time something is printed.
const KEPT_FOR: Duration = Duration::from_secs(24 * 60 * 60);
const LONGEST_NAME: usize = 120;
/// In each printout's folder: the name of the PDF this app wrote there. Only
/// that file is ever removed again.
const RECORD: &str = "printed-by-invoice-maker";
/// How many folder names to try for one printout before giving up.
const FOLDER_NAMES: u32 = 50;
/// The request header carrying the PDF's file name; the body is the PDF.
const NAME_HEADER: &str = "file-name";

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

fn is_regular_file(path: &Path) -> bool {
    fs::symlink_metadata(path).is_ok_and(|details| details.is_file())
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

/// Remove printouts older than a day: in each folder this module made, the one
/// PDF its record names, then the record, then the folder if nothing else is
/// in it. A file the app did not write is never removed, whatever its name.
/// Nothing here is worth failing a print over, so every error is passed by.
fn remove_old_printouts(root: &Path, now: SystemTime) {
    let Ok(entries) = fs::read_dir(root) else {
        return;
    };
    for entry in entries.flatten() {
        let folder = entry.path();
        let name = entry.file_name();
        let Some(name) = name.to_str() else { continue };
        let Ok(details) = fs::symlink_metadata(&folder) else {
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
        let record = folder.join(RECORD);
        if !old || !is_regular_file(&record) {
            continue;
        }
        if let Ok(written) = fs::read_to_string(&record) {
            let pdf = folder.join(&written);
            if is_plain_pdf_name(&written)
                && is_regular_file(&pdf)
                && fs::remove_file(&pdf).is_err()
            {
                // Still there (open in the viewer on some systems): keep the
                // record, so the next print knows to try again.
                continue;
            }
        }
        let _ = fs::remove_file(&record);
        let _ = fs::remove_dir(&folder); // only if it is now empty
    }
}

/// A new, empty folder for one printout. A name already taken (the clock can
/// show the same millisecond twice across restarts) is passed over.
fn new_printout_folder(root: &Path, now: SystemTime) -> Result<PathBuf, String> {
    let stamp = now
        .duration_since(UNIX_EPOCH)
        .map(|since| since.as_millis())
        .unwrap_or(0);
    for _ in 0..FOLDER_NAMES {
        let folder = root.join(format!(
            "{stamp}-{}",
            SEQUENCE.fetch_add(1, Ordering::Relaxed)
        ));
        match create_private_folder(&folder) {
            Ok(()) => return Ok(folder),
            Err(error) if error.kind() == ErrorKind::AlreadyExists => continue,
            Err(error) => return Err(error.to_string()),
        }
    }
    Err("No folder could be made for the printout".to_string())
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
    match create_private_folder(root) {
        Ok(()) => {}
        // Already there, or made by a print that started at the same moment.
        Err(_) if root.is_dir() => {}
        Err(error) => return Err(error.to_string()),
    }
    remove_old_printouts(root, now);
    let folder = new_printout_folder(root, now)?;
    // The record first: a PDF with no record would never be cleaned up.
    fs::write(folder.join(RECORD), file_name).map_err(|error| error.to_string())?;
    let path = folder.join(file_name);
    fs::write(&path, bytes).map_err(|error| error.to_string())?;
    Ok(path)
}

/// Run a program that opens a file and say whether it succeeded.
fn run_and_check(command: &mut Command) -> Result<(), String> {
    let output = command
        .stdin(Stdio::null())
        .output()
        .map_err(|error| error.to_string())?;
    if output.status.success() {
        return Ok(());
    }
    let said = String::from_utf8_lossy(&output.stderr).trim().to_string();
    Err(if said.is_empty() {
        format!("The PDF viewer could not be opened ({})", output.status)
    } else {
        said
    })
}

/// Asks macOS which application opens a file, and answers with that
/// application's path. Run by `osascript`, it uses AppKit directly: it sends
/// no Apple Events, so the person is never asked to let this app control another.
const VIEWER_OF: &str = "function run(argv) { ObjC.import('AppKit'); \
    var app = $.NSWorkspace.sharedWorkspace.URLForApplicationToOpenURL($.NSURL.fileURLWithPath(argv[0])); \
    return app.isNil() ? '' : ObjC.unwrap(app.path); }";

/// How long after the PDF was handed to Preview it is handed over again.
const SHOWN_AGAIN_AFTER: Duration = Duration::from_millis(700);

/// Whether the application at this path (as `VIEWER_OF` answers) is Preview.
fn is_preview(application: &str) -> bool {
    Path::new(application.trim()).file_name() == Some(std::ffi::OsStr::new("Preview.app"))
}

/// Whether Preview is what opens this file. False when that cannot be found out.
fn opens_in_preview(path: &Path) -> bool {
    Command::new("/usr/bin/osascript")
        .args(["-l", "JavaScript", "-e", VIEWER_OF])
        .arg(path)
        .stdin(Stdio::null())
        .output()
        .is_ok_and(|output| {
            output.status.success() && is_preview(&String::from_utf8_lossy(&output.stdout))
        })
}

/// Make sure the report just opened is the one in front in Preview.
///
/// With several documents already open, Preview sometimes opens a new one
/// behind the window it had selected. Command-P there, as the app has just
/// told the person to do, would print the wrong report. Asked to open a
/// document it already has open, Preview brings that document's window
/// forward, so the PDF is handed to it a second time a moment later.
///
/// Only for Preview: another viewer (a browser, say) might open the same PDF
/// twice. Done in the background: the report is already open, and whether
/// this second step works changes nothing about that.
fn show_again_in_preview(path: PathBuf) {
    std::thread::spawn(move || {
        if !opens_in_preview(&path) {
            return;
        }
        std::thread::sleep(SHOWN_AGAIN_AFTER);
        let _ = run_and_check(Command::new("/usr/bin/open").arg(&path));
    });
}

/// Open the PDF in the default PDF viewer.
///
/// On a Mac this runs `open` itself and reads its result: `open` reports when
/// no application can open the file, which the opener plugin does not wait to
/// hear, and the caller must know in order to print another way instead.
fn open_in_viewer(app: &AppHandle, path: &Path) -> Result<(), String> {
    if cfg!(target_os = "macos") {
        run_and_check(Command::new("/usr/bin/open").arg(path))?;
        show_again_in_preview(path.to_path_buf());
        return Ok(());
    }
    app.opener()
        .open_path(path.to_string_lossy().into_owned(), None::<String>)
        .map_err(|error| error.to_string())
}

/// The PDF out of a request's body. It normally arrives as the bytes
/// themselves. Where the webview cannot send a binary body, Tauri falls back
/// to sending the same bytes as a list of numbers, which is accepted as well.
fn pdf_bytes(body: &InvokeBody) -> Result<Vec<u8>, String> {
    let not_a_pdf = || "The report did not come out as a PDF".to_string();
    match body {
        InvokeBody::Raw(bytes) => Ok(bytes.clone()),
        InvokeBody::Json(serde_json::Value::Array(numbers)) => numbers
            .iter()
            .map(|number| number.as_u64().and_then(|byte| u8::try_from(byte).ok()))
            .collect::<Option<Vec<u8>>>()
            .ok_or_else(not_a_pdf),
        InvokeBody::Json(_) => Err(not_a_pdf()),
    }
}

/// Write a report's PDF to a temporary folder and open it in the PDF viewer.
/// The request's body is the PDF and its `file-name` header the name to give it.
#[tauri::command]
pub async fn open_pdf_for_printing(app: AppHandle, request: Request<'_>) -> Result<(), String> {
    let file_name = request
        .headers()
        .get(NAME_HEADER)
        .and_then(|value| value.to_str().ok())
        .ok_or("The printout has no file name")?
        .to_string();
    let bytes = pdf_bytes(request.body())?;
    tauri::async_runtime::spawn_blocking(move || {
        let path = write_for_printing(
            &std::env::temp_dir().join(FOLDER),
            &file_name,
            &bytes,
            SystemTime::now(),
        )?;
        open_in_viewer(&app, &path)
    })
    .await
    .map_err(|error| error.to_string())?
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
        let unrecorded = folder.root().join("1-1");
        fs::create_dir(&unrecorded).unwrap();
        fs::write(unrecorded.join("Receipts.pdf"), PDF).unwrap();
        let loose = folder.root().join("loose.pdf");
        fs::write(&loose, PDF).unwrap();
        let old_folder = old.parent().unwrap().to_path_buf();
        fs::write(old_folder.join("notes.txt"), "not a printout").unwrap();
        // A PDF someone put beside the printout: not the one the app wrote.
        fs::write(old_folder.join("Receipts.pdf"), PDF).unwrap();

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
        assert!(!old_folder.join(RECORD).exists());
        assert!(old_folder.join("notes.txt").exists());
        assert!(old_folder.join("Receipts.pdf").exists());
        assert!(unrecorded.join("Receipts.pdf").exists());
        assert!(stranger.join("keep.pdf").exists());
        assert!(loose.exists());
        assert!(newest.exists());
    }

    #[test]
    fn an_old_printout_with_nothing_else_beside_it_is_removed_folder_and_all() {
        let folder = Folder::new("prune-whole");
        let earlier = SystemTime::now();
        let old = write_for_printing(&folder.root(), "Year-End-Report-2025.pdf", PDF, earlier)
            .expect("old printout");
        let old_folder = old.parent().unwrap().to_path_buf();

        let later = earlier + Duration::from_secs(2 * 24 * 60 * 60);
        write_for_printing(&folder.root(), "Year-End-Report-2026.pdf", PDF, later)
            .expect("printout two days later");
        assert!(!old_folder.exists());
    }

    #[test]
    fn a_folder_name_already_taken_is_passed_over() {
        let folder = Folder::new("taken");
        let now = UNIX_EPOCH + Duration::from_millis(1_765_650_000_000);
        fs::create_dir_all(folder.root()).unwrap();
        // Whatever the counter gives next, the next few names are taken.
        let next = SEQUENCE.load(Ordering::Relaxed);
        for sequence in next..next + 3 {
            let taken = folder.root().join(format!("1765650000000-{sequence}"));
            fs::create_dir(&taken).unwrap();
            fs::write(taken.join("Year-End-Report-2026.pdf"), b"%PDF-earlier").unwrap();
        }

        let path = write_for_printing(&folder.root(), "Year-End-Report-2026.pdf", PDF, now)
            .expect("a free name is found");
        assert_eq!(fs::read(&path).unwrap(), PDF);
        for sequence in next..next + 3 {
            let taken = folder.root().join(format!("1765650000000-{sequence}"));
            assert_eq!(
                fs::read(taken.join("Year-End-Report-2026.pdf")).unwrap(),
                b"%PDF-earlier",
                "an earlier printout is never overwritten"
            );
        }
    }

    #[test]
    fn a_file_where_the_printout_folder_should_be_is_left_alone() {
        let folder = Folder::new("blocked");
        fs::write(folder.root(), "not a folder").unwrap();
        let result = write_for_printing(
            &folder.root(),
            "Year-End-Report-2026.pdf",
            PDF,
            SystemTime::now(),
        );
        assert!(result.is_err());
        assert_eq!(fs::read_to_string(folder.root()).unwrap(), "not a folder");
    }

    #[cfg(unix)]
    #[test]
    fn a_viewer_that_could_not_be_opened_is_reported() {
        assert!(run_and_check(&mut Command::new("true")).is_ok());
        assert!(run_and_check(&mut Command::new("false")).is_err());
        let said =
            run_and_check(Command::new("sh").args(["-c", "echo no application >&2; exit 1"]));
        assert_eq!(said.unwrap_err(), "no application");
        assert!(run_and_check(&mut Command::new("/no/such/program")).is_err());
    }

    #[test]
    fn only_preview_is_handed_the_pdf_a_second_time() {
        assert!(is_preview("/System/Applications/Preview.app\n"));
        assert!(is_preview("/Applications/Preview.app"));
        for other in [
            "",
            "\n",
            "/Applications/Google Chrome.app",
            "/Applications/Adobe Acrobat Reader.app",
            "/Applications/Preview.app/Contents/MacOS/Preview",
            "/Applications/PDF Preview.app.bak",
            "Preview",
        ] {
            assert!(!is_preview(other), "{other}");
        }
    }

    #[test]
    fn the_pdf_is_read_from_either_form_of_request_body() {
        assert_eq!(pdf_bytes(&InvokeBody::Raw(PDF.to_vec())).unwrap(), PDF);
        // The fallback transport sends the bytes as a list of numbers.
        let as_numbers = serde_json::json!(PDF.to_vec());
        assert_eq!(pdf_bytes(&InvokeBody::Json(as_numbers)).unwrap(), PDF);
        for not_bytes in [
            serde_json::json!({ "bytes": [37, 80] }),
            serde_json::json!([37, 80, 256]),
            serde_json::json!([37, -1]),
            serde_json::json!([37, "P"]),
            serde_json::json!(null),
        ] {
            assert!(pdf_bytes(&InvokeBody::Json(not_bytes)).is_err());
        }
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
