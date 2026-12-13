// This machine as a runner, from the app: register the computer the app runs on as a GitHub
// Actions runner, read its CPU and memory for the dashboard, and remove it. The work (and the
// checks on every name) is in the shared core, crates/core/src/hostrunner.rs; registering and
// removing stream their progress lines to the page over a channel. Nothing here runs until the
// page asks, and the page only asks when you press Register or Remove.

use pitwall_core::hostrunner;
use serde_json::Value;
use tauri::ipc::Channel;

async fn blocking<T: Send + 'static>(f: impl FnOnce() -> T + Send + 'static) -> Result<T, String> {
    tauri::async_runtime::spawn_blocking(f)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn host_runner_status() -> Result<Value, String> {
    blocking(hostrunner::status).await
}

#[tauri::command]
pub async fn host_runner_check(input: Value) -> Result<Value, String> {
    blocking(move || hostrunner::check(&input)).await?
}

#[tauri::command]
pub async fn host_runner_add(input: Value, on_line: Channel<String>) -> Result<String, String> {
    blocking(move || {
        hostrunner::add(&input, move |line| {
            let _ = on_line.send(line);
        })
        .map(|(last, _)| last)
    })
    .await?
}

#[tauri::command]
pub async fn host_runner_remove(name: String, on_line: Channel<String>) -> Result<String, String> {
    blocking(move || {
        hostrunner::remove(&name, move |line| {
            let _ = on_line.send(line);
        })
        .map(|(last, _)| last)
    })
    .await?
}

/// The runners registered here and this machine's CPU and memory, for the poller; null when none.
#[tauri::command]
pub async fn host_runner_live() -> Result<Value, String> {
    blocking(hostrunner::live).await
}

/// Starts again the runners the app itself keeps running (where there is no launchd or systemd).
pub fn resume() {
    std::thread::spawn(hostrunner::resume);
}
