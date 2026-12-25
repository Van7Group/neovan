mod project;
mod remote;
mod opencode;
mod engine;
mod ratings;
mod profiles;
mod providers;
mod mcp;
mod skills;
mod git;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .manage(opencode::Local::default())
        .manage(project::Folders::default())
        .invoke_handler(tauri::generate_handler![
            project::pick_project, project::restore_project, project::forget_project, project::project_action, project::stop_check,
            remote::remote_hosts, remote::remote_folders, remote::remote_health, remote::pick_remote,
            remote::away_start, remote::away_read, remote::away_stop,
            profiles::opencode_profiles, profiles::profile_names, profiles::create_profile,
            profiles::rename_profile, profiles::login_profile, profiles::cancel_login_profile, profiles::profile_emails, opencode::local_opencode,
            ratings::aa_leaderboard, ratings::aa_configured, ratings::aa_page, ratings::aa_key,
            providers::provider_ids, providers::provider_counts, providers::provider_key, providers::provider_advance_key,
            mcp::mcp_list, mcp::mcp_save, mcp::mcp_change, mcp::mcp_check,
            skills::skills_list, skills::skills_add, skills::skills_change,
            opencode::stop_opencode, opencode::answer_opencode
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
