use std::path::Path;
use tauri::{Emitter, Manager};

#[derive(Clone, serde::Serialize)]
struct OpenedFilePayload {
    path: String,
    content: String,
}

fn read_opened_file(arg: &str) -> Option<OpenedFilePayload> {
    if arg.starts_with('-') {
        return None;
    }
    let path = Path::new(arg);
    if !path.exists() || !path.is_file() {
        return None;
    }
    let raw = std::fs::read(path).ok()?;
    let text = String::from_utf8(raw)
        .unwrap_or_else(|e| String::from_utf8_lossy(e.as_bytes()).into_owned());
    let content = text.strip_prefix('\u{FEFF}').unwrap_or(&text).to_string();
    Some(OpenedFilePayload {
        path: arg.to_string(),
        content,
    })
}

// Learn more about Tauri commands at https://tauri.app/develop/calling-rust/
#[tauri::command]
fn greet(name: &str) -> String {
    format!("Hello, {}! You've been greeted from Rust!", name)
}

#[tauri::command]
fn get_opened_file() -> Option<OpenedFilePayload> {
    std::env::args()
        .skip(1)
        .find_map(|arg| read_opened_file(&arg))
}

#[tauri::command]
fn read_cli_file(path: String) -> Option<OpenedFilePayload> {
    read_opened_file(&path)
}

#[tauri::command]
fn confirm_app_exit(app: tauri::AppHandle) {
    app.exit(0);
}

#[cfg(target_os = "windows")]
fn apply_dark_title_bar(window: &tauri::WebviewWindow) {
    #[link(name = "dwmapi")]
    extern "system" {
        fn DwmSetWindowAttribute(
            hwnd: isize,
            dw_attribute: u32,
            pv_attribute: *const core::ffi::c_void,
            cb_attribute: u32,
        ) -> i32;
    }

    const DWMWA_USE_IMMERSIVE_DARK_MODE: u32 = 20;
    const DWMWA_CAPTION_COLOR: u32 = 35;
    const DWMWA_TEXT_COLOR: u32 = 36;
    // ToolLab Master CI Studio Royal Blue (#2563EB) in Win32 COLORREF (0x00BBGGRR)
    const TITLE_BAR_BG_COLOR: u32 = 0x00EB6325;
    const TITLE_BAR_TEXT_COLOR: u32 = 0x00FFFFFF;

    if let Ok(hwnd) = window.hwnd() {
        let hwnd_val = hwnd.0 as isize;
        let dark_mode: i32 = 1;
        unsafe {
            let _ = DwmSetWindowAttribute(
                hwnd_val,
                DWMWA_USE_IMMERSIVE_DARK_MODE,
                (&dark_mode as *const i32).cast(),
                core::mem::size_of::<i32>() as u32,
            );
            let _ = DwmSetWindowAttribute(
                hwnd_val,
                DWMWA_CAPTION_COLOR,
                (&TITLE_BAR_BG_COLOR as *const u32).cast(),
                core::mem::size_of::<u32>() as u32,
            );
            let _ = DwmSetWindowAttribute(
                hwnd_val,
                DWMWA_TEXT_COLOR,
                (&TITLE_BAR_TEXT_COLOR as *const u32).cast(),
                core::mem::size_of::<u32>() as u32,
            );
        }
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .setup(|app| {
            if let Some(window) = app.get_webview_window("main") {
                let _ = window.set_theme(Some(tauri::Theme::Dark));
                #[cfg(target_os = "windows")]
                apply_dark_title_bar(&window);
            }
            Ok(())
        })
        .plugin(tauri_plugin_single_instance::init(|app, args, _cwd| {
            if let Some(window) = app.get_webview_window("main") {
                let _ = window.unminimize();
                let _ = window.set_focus();
            }

            for arg in args.into_iter().skip(1) {
                if !arg.starts_with('-') {
                    let path = Path::new(&arg);
                    if path.exists() && path.is_file() {
                        let _ = app.emit("open-file-from-cli", arg);
                    }
                }
            }
        }))
        .on_window_event(|window, event| {
            if window.label() == "main" {
                if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                    api.prevent_close();
                    let _ = window.emit("app-close-requested", ());
                }
            }
        })
        .plugin(tauri_plugin_fs::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .invoke_handler(tauri::generate_handler![
            greet,
            get_opened_file,
            read_cli_file,
            confirm_app_exit
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
