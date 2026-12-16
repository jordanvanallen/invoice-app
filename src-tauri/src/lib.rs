// Learn more about Tauri commands at https://tauri.app/develop/calling-rust/
mod backup;
mod database;
mod print;
#[cfg(target_os = "macos")]
mod print_dialog;
mod restore;

#[tauri::command]
fn greet(name: &str) -> String {
    format!("Hello, {}! You've been greeted from Rust!", name)
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let mut builder = tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_sql::Builder::default().build())
        .plugin(tauri_plugin_fs::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_process::init());

    #[cfg(desktop)]
    {
        builder = builder.plugin(tauri_plugin_updater::Builder::new().build());
    }

    builder
        .manage(backup::CopyLock::default())
        .manage(restore::RestoreLock::default())
        .invoke_handler(tauri::generate_handler![
            greet,
            database::execute_sqlite_transaction,
            backup::copy_sqlite_database,
            backup::list_dated_backups,
            restore::begin_restore_at_startup,
            restore::confirm_restore,
            restore::restore_announced,
            restore::reject_restore,
            restore::cancel_staged_restore,
            print::open_pdf_for_printing
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
