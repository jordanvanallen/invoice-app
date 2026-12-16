//! The Mac's own print dialog for a PDF.
//!
//! On a Mac a report is printed from the PDF the app generates (see
//! `print.rs`). That PDF used to be opened in Preview, to be printed from
//! there. But Preview does not reliably show the document it was just given:
//! with other documents open it can add the new one as a tab, or a window,
//! behind the one it had selected, and nothing sent from outside will select
//! it. Command-P there prints the wrong report.
//!
//! So the app shows the print dialog itself, as a sheet on its own window,
//! with the PDF in it. PDFKit, which is what Preview prints with, makes the
//! print job; there is no second window to find.

use objc2::rc::Retained;
use objc2::{AnyThread, MainThreadMarker};
use objc2_app_kit::{NSPrintInfo, NSWindow};
use objc2_foundation::{NSCopying, NSString, NSURL};
use objc2_pdf_kit::{PDFDocument, PDFPrintScalingMode};
use std::ffi::c_void;
use std::path::Path;

/// Show the print dialog for the PDF at `path` on the window `ns_window`
/// points to. Must be called on the main thread. Returns as soon as the
/// dialog is up: printing, or cancelling, is then between the person and macOS.
///
/// # Safety
///
/// `ns_window` must be null or point to a live `NSWindow`.
pub unsafe fn show(ns_window: *mut c_void, path: &Path, job_title: &str) -> Result<(), String> {
    let on_main_thread =
        MainThreadMarker::new().ok_or("The print dialog was asked for off the main thread")?;
    let window = (ns_window as *const NSWindow)
        .as_ref()
        .ok_or("The app has no window to show the print dialog on")?;
    if window.attachedSheet().is_some() {
        // A dialog is already up on the window (the last report's, still open): one at a time.
        return Ok(());
    }
    let url = NSURL::fileURLWithPath(&NSString::from_str(&path.to_string_lossy()));
    let document = PDFDocument::initWithURL(PDFDocument::alloc(), &url)
        .ok_or("The report's PDF could not be read for printing")?;

    // The PDF has its own margins: none are added, and a page is only made smaller, never
    // larger, where the paper is smaller than the page. (A copy, so that the settings other
    // printing in the app starts from are left alone.)
    let settings: Retained<NSPrintInfo> = NSPrintInfo::sharedPrintInfo().copy();
    settings.setTopMargin(0.0);
    settings.setBottomMargin(0.0);
    settings.setLeftMargin(0.0);
    settings.setRightMargin(0.0);
    // Where a page is made smaller it sits in the middle of the paper, not in a corner.
    settings.setHorizontallyCentered(true);
    settings.setVerticallyCentered(true);

    let operation = document
        .printOperationForPrintInfo_scalingMode_autoRotate(
            Some(&settings),
            PDFPrintScalingMode::PageScaleDownToFit,
            true,
            on_main_thread,
        )
        .ok_or("macOS could not prepare the report for printing")?;
    operation.setJobTitle(Some(&NSString::from_str(job_title)));
    // A sheet on the app's window. The operation keeps the document, and AppKit keeps the
    // operation, for as long as the sheet is up.
    operation.runOperationModalForWindow_delegate_didRunSelector_contextInfo(
        window,
        None,
        None,
        std::ptr::null_mut(),
    );
    Ok(())
}
