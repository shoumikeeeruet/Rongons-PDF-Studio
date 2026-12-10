// Hide the console window on Windows in release builds.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use tauri::{Emitter, Manager};

/// PDF paths given on the command line (for example when you double-click a PDF in Explorer).
fn pdf_args<I: IntoIterator<Item = String>>(args: I) -> Vec<String> {
    args.into_iter()
        .skip(1)
        .filter(|a| a.to_lowercase().ends_with(".pdf"))
        .collect()
}

/// Reads a PDF from disk and sends the raw bytes to the window (no JSON conversion, so it is fast).
#[tauri::command]
fn read_pdf(path: String) -> Result<tauri::ipc::Response, String> {
    std::fs::read(&path)
        .map(tauri::ipc::Response::new)
        .map_err(|e| format!("Could not open {}: {}", path, e))
}

/// True if the file still exists (used for the recent files list).
#[tauri::command]
fn file_exists(path: String) -> bool {
    std::path::Path::new(&path).is_file()
}

/// Files the app was started with.
#[tauri::command]
fn startup_files() -> Vec<String> {
    pdf_args(std::env::args())
}

/// Opens Windows Explorer with the file selected.
#[tauri::command]
fn show_in_folder(path: String) {
    #[cfg(target_os = "windows")]
    {
        let _ = std::process::Command::new("explorer")
            .arg(format!("/select,{}", path))
            .spawn();
    }
    #[cfg(not(target_os = "windows"))]
    {
        if let Some(parent) = std::path::Path::new(&path).parent() {
            let _ = std::process::Command::new("xdg-open").arg(parent).spawn();
        }
    }
}

/// Opens the print window for the current page using WebView2's native API.
/// `system = false` shows the Edge print preview, `true` shows the classic Windows print dialog.
/// This is more reliable than calling window.print() from a script.
#[tauri::command]
async fn show_print_ui(window: tauri::WebviewWindow, system: bool) -> Result<(), String> {
    #[cfg(windows)]
    {
        let (tx, rx) = std::sync::mpsc::channel::<Result<(), String>>();
        window
            .with_webview(move |pw| {
                use webview2_com::Microsoft::Web::WebView2::Win32::{
                    ICoreWebView2_16, COREWEBVIEW2_PRINT_DIALOG_KIND_BROWSER,
                    COREWEBVIEW2_PRINT_DIALOG_KIND_SYSTEM,
                };
                use windows_core::Interface;
                let kind = if system {
                    COREWEBVIEW2_PRINT_DIALOG_KIND_SYSTEM
                } else {
                    COREWEBVIEW2_PRINT_DIALOG_KIND_BROWSER
                };
                let result = unsafe {
                    pw.controller()
                        .CoreWebView2()
                        .and_then(|core| core.cast::<ICoreWebView2_16>())
                        .and_then(|core16| core16.ShowPrintUI(kind))
                };
                let _ = tx.send(result.map_err(|e| e.to_string()));
            })
            .map_err(|e| e.to_string())?;
        rx.recv_timeout(std::time::Duration::from_secs(10))
            .map_err(|e| e.to_string())?
    }
    #[cfg(not(windows))]
    {
        let _ = (window, system);
        Err("native print window is only available on Windows".into())
    }
}

fn main() {
    tauri::Builder::default()
        // Only one window: opening another PDF from Explorer adds a tab to the running app.
        .plugin(tauri_plugin_single_instance::init(|app, args, _cwd| {
            if let Some(w) = app.get_webview_window("main") {
                let _ = w.unminimize();
                let _ = w.set_focus();
            }
            let files = pdf_args(args);
            if !files.is_empty() {
                let _ = app.emit("open-files", files);
            }
        }))
        .plugin(tauri_plugin_dialog::init())
        .invoke_handler(tauri::generate_handler![
            read_pdf,
            file_exists,
            startup_files,
            show_in_folder,
            show_print_ui
        ])
        .run(tauri::generate_context!())
        .expect("error while running Rongon's PDF Studio");
}
