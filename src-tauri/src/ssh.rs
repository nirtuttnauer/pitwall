// SSH to a target's hosts: the cluster snapshot, and a running job's log read from its pod.
// The work (and the checks on hosts and Kubernetes names, so the page can't pass ssh options
// or shell) is in the shared core, crates/core/src/ssh.rs; these are the page's commands.

use pitwall_core::ssh;
use serde::Serialize;

#[derive(Serialize)]
pub struct Snapshot {
    host: String,
    stdout: String,
}

#[tauri::command]
pub async fn pi_snapshot(hosts: Vec<String>, full: bool) -> Result<Snapshot, String> {
    tauri::async_runtime::spawn_blocking(move || {
        // FULL=0 lets the script skip what rarely changes; the page reuses its last full snapshot.
        ssh::snapshot(&hosts, full).map(|(host, stdout)| Snapshot { host, stdout })
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn live_log(
    hosts: Vec<String>,
    namespace: String,
    pod: String,
) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || ssh::live_log(&hosts, &namespace, &pod))
        .await
        .map_err(|e| e.to_string())?
}
