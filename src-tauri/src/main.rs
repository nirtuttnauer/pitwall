// Pitwall desktop app. The page (../src) does all polling and rendering; this side only
// exposes a few narrow commands:
//   pi_snapshot   — SSH to one of a target's hosts and return its cluster snapshot as JSON
//   gh_token      — the token from `gh auth token`, for GitHub API calls
//   load_config / save_config — the targets, stored as JSON in the app's config folder
//   job_log       — the end of one job's log, via `gh api`
//   live_log      — the log a runner pod is writing for its running job, over SSH
//   change_repo   — give a repo runners or take them away (pi-repo.sh), streaming its progress
//   host_runner_* — this machine as a GitHub Actions runner: status, check, add, remove (streaming)
//                    and live (its CPU and memory for the dashboard)
//   update_tray   — the menu bar item's title and right-click menu lines
//   open_main     — bring the main window forward from the menu bar panel
//   log_load / log_append / log_save — the line-per-record files: finished jobs ("history"),
//                    the hosts' vitals ("health") and the audit log ("audit")
//   read_audit     — the audit log's latest entries, newest first, for Settings' Recent changes
//   check_update / install_update — signed updates from GitHub Releases
//   demo_mode     — whether PITWALL_DEMO asks for fictional data
// Hosts and labels are checked too, so the webview can't pass ssh options: the SSH, gh and
// config code is the shared core in ../crates/core, which the terminal UI also runs on.
// This file is the wiring; each group of commands has its own file beside it.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod config;
mod github;
mod hostrunner;
mod records;
mod repos;
mod ssh;
mod tray;
mod updates;

#[cfg(target_os = "macos")]
use tauri::RunEvent;
use tauri::WindowEvent;

/// PITWALL_DEMO=1 shows fictional data; PITWALL_DEMO=insights also opens on Insights.
#[tauri::command]
fn demo_mode() -> Option<String> {
    std::env::var("PITWALL_DEMO")
        .ok()
        .filter(|v| !v.is_empty() && v != "0")
}

pub(crate) fn now_ms() -> u64 {
    pitwall_core::now_ms() as u64
}

pub(crate) async fn blocking<T: Send + 'static>(
    f: impl FnOnce() -> T + Send + 'static,
) -> Result<T, String> {
    tauri::async_runtime::spawn_blocking(f)
        .await
        .map_err(|e| e.to_string())
}

fn main() {
    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .invoke_handler(tauri::generate_handler![
            ssh::pi_snapshot,
            ssh::live_log,
            github::gh_token,
            github::job_log,
            config::load_config,
            config::save_config,
            records::log_load,
            records::log_append,
            records::log_save,
            records::read_audit,
            repos::change_repo,
            hostrunner::host_runner_status,
            hostrunner::host_runner_check,
            hostrunner::host_runner_add,
            hostrunner::host_runner_remove,
            hostrunner::host_runner_live,
            tray::update_tray,
            tray::open_main,
            updates::check_update,
            updates::install_update,
            demo_mode
        ])
        .setup(|app| {
            // Runners the app keeps running itself (no launchd or systemd) start again with it.
            if demo_mode().is_none() {
                hostrunner::resume();
            }
            Ok(tray::build(app)?)
        })
        // Closing the window keeps Pitwall in the menu bar; Quit is in the tray menu and ⌘Q.
        .on_window_event(|window, event| match event {
            WindowEvent::CloseRequested { api, .. } => {
                api.prevent_close();
                let _ = window.hide();
            }
            // The panel goes away as soon as you click elsewhere.
            WindowEvent::Focused(false) if window.label() == "panel" => {
                tray::panel_hidden();
                let _ = window.hide();
            }
            _ => {}
        })
        .build(tauri::generate_context!())
        .expect("error while running Pitwall")
        .run(|app, event| {
            #[cfg(target_os = "macos")]
            if let RunEvent::Reopen { .. } = event {
                tray::show_window(app);
            }
            #[cfg(not(target_os = "macos"))]
            let _ = (app, event);
        });
}
