// Give a repo runners, or take them away, from the app. The work (and the checks on every
// name) is in the shared core, crates/core/src/repos.rs; this command streams its progress
// lines to the page over a channel.

use pitwall_core::repos;
use tauri::ipc::Channel;

#[tauri::command]
pub async fn change_repo(
    hosts: Vec<String>,
    op: String,
    owner: String,
    repo: String,
    label: String,
    on_line: Channel<String>,
) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || {
        repos::change(&hosts, &op, &owner, &repo, &label, move |line| {
            let _ = on_line.send(line);
        })
    })
    .await
    .map_err(|e| e.to_string())?
}
