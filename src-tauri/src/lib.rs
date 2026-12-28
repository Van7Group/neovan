mod project;
mod remote;
mod opencode;
mod codex;
mod engine;
mod ratings;
mod profiles;
mod providers;
mod servers;
mod mcp;
mod skills;
mod git;
mod job;
mod tray;

// Links of answers go to the browser of the user. Nothing but web addresses is ever opened.
fn web(url: &tauri::Url) -> bool {
    matches!(url.scheme(), "https" | "http") && url.host_str().is_some_and(|h| h != "tauri.localhost" && h != "ipc.localhost")
}

#[cfg(windows)]
fn open_in_browser(url: &tauri::Url) {
    use windows_sys::Win32::UI::{Shell::ShellExecuteW, WindowsAndMessaging::SW_SHOWNORMAL};
    let wide = |s: &str| s.encode_utf16().chain([0]).collect::<Vec<u16>>();
    let (verb, target) = (wide("open"), wide(url.as_str()));
    // SAFETY: both strings end with a zero and outlive the call.
    unsafe { ShellExecuteW(std::ptr::null_mut(), verb.as_ptr(), target.as_ptr(), std::ptr::null(), std::ptr::null(), SW_SHOWNORMAL); }
}
#[cfg(not(windows))]
fn open_in_browser(_: &tauri::Url) {}

#[cfg(test)]
mod tests {
    #[test]
    fn only_web_addresses_leave_the_app() {
        let web = |s: &str| super::web(&s.parse().unwrap());
        assert!(web("https://example.com/a?b=1") && web("http://localhost:3000/"));
        for bad in ["file:///C:/Windows/System32/calc.exe", "javascript:alert(1)", "ms-settings:display",
            "http://tauri.localhost/", "http://ipc.localhost/x", "about:blank"] {
            assert!(!web(bad), "{bad}");
        }
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        // First of all plugins: a second start only brings the open window to the front.
        .plugin(tauri_plugin_single_instance::init(|app, args, _| if !tray::quiet(args) { tray::show(app) }))
        .plugin(tauri_plugin_window_state::Builder::new()
            .with_state_flags(tray::KEPT).build())
        .setup(|app| {
            // Without the icon the app still works, then closing the window ends it as before.
            let hidden = tray::create(app.handle()).is_ok() && tray::quiet(std::env::args()) && !tray::asked_to_show(app.handle());
            std::thread::spawn(|| opencode::sweep(&std::env::temp_dir()));
            let config = app.config().app.windows.iter().find(|w| w.label == "main").cloned().ok_or("window")?;
            tauri::WebviewWindowBuilder::from_config(app.handle(), &config)?
                .visible(!hidden)
                .on_new_window(|url, _| {
                    if web(&url) { open_in_browser(&url); }
                    tauri::webview::NewWindowResponse::Deny
                })
                .build()?;
            Ok(())
        })
        .on_window_event(tray::on_window)
        .manage(opencode::Local::default())
        .manage(codex::Runs::default())
        .manage(project::Folders::default())
        .invoke_handler(tauri::generate_handler![
            project::pick_project, project::restore_project, project::forget_project, project::project_action, project::stop_check,
            remote::remote_hosts, remote::remote_folders, remote::remote_health, remote::pick_remote,
            remote::away_start, remote::away_read, remote::away_stop,
            profiles::opencode_profiles, profiles::profile_names, profiles::create_profile,
            profiles::rename_profile, profiles::login_profile, profiles::cancel_login_profile, profiles::profile_emails, opencode::local_opencode,
            ratings::aa_leaderboard, ratings::aa_configured, ratings::aa_page, ratings::aa_key,
            providers::provider_ids, providers::provider_counts, providers::provider_key,
            servers::servers, servers::server_add, servers::server_refresh, servers::model_prices,
            mcp::mcp_list, mcp::mcp_save, mcp::mcp_change, mcp::mcp_check,
            skills::skills_list, skills::skills_add, skills::skills_change,
            opencode::stop_opencode, opencode::answer_opencode,
            codex::codex_profiles, codex::codex_answer, codex::codex_warm, codex::codex_respond, codex::codex_stop, codex::codex_reset,
            codex::codex_profile_create, codex::codex_login_start, codex::codex_login_cancel, codex::codex_account,
            tray::tray_words, tray::autostart, tray::before_restart, tray::after_failed_install
        ])
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_process::init())
        .plugin(tauri_plugin_http::init())
        .build(tauri::generate_context!())
        .expect("error while building NeoVan")
        .run(|app, event| {
            if matches!(event, tauri::RunEvent::Exit) {
                use tauri::Manager;
                app.state::<opencode::Local>().stop();
            }
        });
}
