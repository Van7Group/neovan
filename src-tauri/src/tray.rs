// Closing the window leaves NeoVan in the notification area, so planned tasks go on.
// The start together with Windows is off until the user turns it on.
use std::sync::atomic::{AtomicBool, Ordering};
use tauri::menu::{Menu, MenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Manager, WindowEvent};

const ID: &str = "main";
// Windows starts the app with this word, then only the icon appears.
pub const QUIET: &str = "--tray";
static QUITTING: AtomicBool = AtomicBool::new(false);

pub fn quiet(args: impl IntoIterator<Item = String>) -> bool {
    args.into_iter().skip(1).any(|arg| arg == QUIET)
}

pub fn show(app: &AppHandle) {
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.unminimize();
        let _ = window.show();
        let _ = window.set_focus();
    }
}

fn menu(app: &AppHandle, open: &str, quit: &str) -> tauri::Result<Menu<tauri::Wry>> {
    Menu::with_items(app, &[&MenuItem::with_id(app, "open", open, true, None::<&str>)?, &MenuItem::with_id(app, "quit", quit, true, None::<&str>)?])
}

pub fn create(app: &AppHandle) -> tauri::Result<()> {
    let mut tray = TrayIconBuilder::with_id(ID).tooltip("NeoVan").menu(&menu(app, "Open NeoVan", "Quit")?)
        .show_menu_on_left_click(false)
        .on_menu_event(|app, event| match event.id().as_ref() {
            "open" => show(app),
            // The page is not told that it ends, so it is asked to save first.
            "quit" => {
                if QUITTING.swap(true, Ordering::AcqRel) { return; }
                let app = app.clone();
                std::thread::spawn(move || {
                    let window = app.get_webview_window("main");
                    if window.as_ref().is_some_and(|w| w.eval("window.dispatchEvent(new Event('pagehide'))").is_ok()) {
                        std::thread::sleep(std::time::Duration::from_millis(400));
                    }
                    if !window.is_some_and(|w| w.close().is_ok()) { app.exit(0); }
                });
            }
            _ => {}
        })
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click { button: MouseButton::Left, button_state: MouseButtonState::Up, .. } = event { show(tray.app_handle()); }
        });
    if let Some(icon) = app.default_window_icon() { tray = tray.icon(icon.clone()); }
    tray.build(app).map(|_| ())
}

pub fn on_window(window: &tauri::Window, event: &WindowEvent) {
    let WindowEvent::CloseRequested { api, .. } = event else { return };
    // Without an icon a hidden window could not be opened again.
    if QUITTING.load(Ordering::Acquire) || window.app_handle().tray_by_id(ID).is_none() { return; }
    if window.hide().is_ok() { api.prevent_close(); }
}

// The icon speaks the language chosen in the settings.
#[tauri::command]
pub fn tray_words(app: AppHandle, open: String, quit: String) -> Result<(), String> {
    let Some(tray) = app.tray_by_id(ID) else { return Ok(()) };
    let menu = menu(&app, &open, &quit).map_err(|_| "tray".to_string())?;
    tray.set_menu(Some(menu)).map_err(|_| "tray".to_string())
}

#[tauri::command]
pub fn autostart(app: AppHandle, on: Option<bool>) -> Result<bool, String> {
    let name = app.package_info().name.clone();
    if let Some(on) = on {
        let exe = std::env::current_exe().map_err(|_| "autostart".to_string())?;
        run_key::set(&name, on.then(|| format!("\"{}\" {QUIET}", exe.display())).as_deref())?;
    }
    Ok(run_key::enabled(&name))
}

#[cfg(windows)]
mod run_key {
    use windows_sys::Win32::System::Registry::{RegDeleteKeyValueW, RegGetValueW, RegSetKeyValueW, HKEY_CURRENT_USER, REG_SZ, RRF_RT_REG_BINARY, RRF_RT_REG_SZ};
    const RUN: &str = r"Software\Microsoft\Windows\CurrentVersion\Run";
    // Task Manager keeps its own switch here: an odd first byte means off.
    const APPROVED: &str = r"Software\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\Run";
    const MISSING: u32 = 2;

    fn wide(s: &str) -> Vec<u16> { s.encode_utf16().chain([0]).collect() }

    fn delete(key: &str, name: &str) -> bool {
        // SAFETY: both strings end with a zero and outlive the call.
        let code = unsafe { RegDeleteKeyValueW(HKEY_CURRENT_USER, wide(key).as_ptr(), wide(name).as_ptr()) };
        code == 0 || code == MISSING
    }

    pub fn set(name: &str, command: Option<&str>) -> Result<(), String> {
        let done = match command {
            Some(command) => {
                let value = wide(command);
                // SAFETY: the strings end with a zero, the size is that of the value in bytes.
                let code = unsafe {
                    RegSetKeyValueW(HKEY_CURRENT_USER, wide(RUN).as_ptr(), wide(name).as_ptr(), REG_SZ, value.as_ptr().cast(), (value.len() * 2) as u32)
                };
                code == 0 && delete(APPROVED, name)
            }
            None => delete(RUN, name) && delete(APPROVED, name),
        };
        if done { Ok(()) } else { Err("autostart".to_string()) }
    }

    pub fn enabled(name: &str) -> bool {
        let mut first = [0u8; 64];
        let mut size = first.len() as u32;
        // SAFETY: the strings end with a zero, no value is read in the first call and the second one gets the size of its buffer.
        unsafe {
            if RegGetValueW(HKEY_CURRENT_USER, wide(RUN).as_ptr(), wide(name).as_ptr(), RRF_RT_REG_SZ, std::ptr::null_mut(), std::ptr::null_mut(), std::ptr::null_mut()) != 0 { return false; }
            let code = RegGetValueW(HKEY_CURRENT_USER, wide(APPROVED).as_ptr(), wide(name).as_ptr(), RRF_RT_REG_BINARY, std::ptr::null_mut(), first.as_mut_ptr().cast(), &mut size);
            code != 0 || first[0] % 2 == 0
        }
    }

    #[cfg(test)]
    pub fn switch_off_like_task_manager(name: &str) {
        use windows_sys::Win32::System::Registry::REG_BINARY;
        let off = [3u8, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
        // SAFETY: the strings end with a zero, the size is that of the array.
        unsafe { RegSetKeyValueW(HKEY_CURRENT_USER, wide(APPROVED).as_ptr(), wide(name).as_ptr(), REG_BINARY, off.as_ptr().cast(), off.len() as u32); }
    }
}
#[cfg(not(windows))]
mod run_key {
    pub fn set(_: &str, _: Option<&str>) -> Result<(), String> { Err("autostart".to_string()) }
    pub fn enabled(_: &str) -> bool { false }
}

#[cfg(test)]
mod tests {
    #[test]
    fn only_the_start_by_windows_is_quiet() {
        let args = |list: &[&str]| super::quiet(list.iter().map(|s| s.to_string()));
        assert!(args(&["neovan.exe", "--tray"]));
        assert!(!args(&["neovan.exe"]) && !args(&["--tray"]) && !args(&["neovan.exe", "--trays"]));
    }

    #[cfg(windows)]
    #[test]
    fn the_start_with_windows_is_written_and_removed() {
        use super::run_key::{enabled, set, switch_off_like_task_manager};
        let name = format!("neovan-test-{}", std::process::id());
        assert!(!enabled(&name));
        set(&name, None).unwrap();
        set(&name, Some("\"C:\\none.exe\" --tray")).unwrap();
        let on = enabled(&name);
        switch_off_like_task_manager(&name);
        let off = enabled(&name);
        set(&name, Some("\"C:\\none.exe\" --tray")).unwrap();
        let again = enabled(&name);
        set(&name, None).unwrap();
        assert!(on && !off && again && !enabled(&name));
    }
}
