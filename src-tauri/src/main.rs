// Pi CI desktop app. The page (../src) does all polling and rendering; this side only
// exposes two fixed commands, so the webview can never run anything else:
//   pi_snapshot  — SSH to the Pi and return the runner scale sets and pods as JSON
//   gh_token     — the token from `gh auth token`, for GitHub API calls
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use serde::Serialize;
use std::path::Path;
use std::process::Command;

const REMOTE: &str = "export KUBECONFIG=/etc/rancher/k3s/k3s.yaml
echo '{\"ars\":'; kubectl get autoscalingrunnersets -A -o json
echo ',\"pods\":'; kubectl get pods -A -o json
echo '}'";

#[derive(Serialize)]
struct Snapshot {
    host: String,
    stdout: String,
}

/// SSH hosts to try in order. Override with PI_HOSTS="a,b".
fn pi_hosts() -> Vec<String> {
    std::env::var("PI_HOSTS")
        .unwrap_or_else(|_| "my-pi-local,my-pi".into())
        .split(',')
        .map(|h| h.trim().to_string())
        .filter(|h| !h.is_empty() && !h.starts_with('-'))
        .collect()
}

/// Apps opened from Finder get a minimal PATH, so look for Homebrew's `gh` directly.
fn gh_path() -> &'static str {
    ["/opt/homebrew/bin/gh", "/usr/local/bin/gh"]
        .into_iter()
        .find(|p| Path::new(p).exists())
        .unwrap_or("gh")
}

fn last_line(bytes: &[u8]) -> String {
    let text = String::from_utf8_lossy(bytes);
    text.trim().lines().last().unwrap_or("failed").to_string()
}

#[tauri::command]
async fn pi_snapshot() -> Result<Snapshot, String> {
    tauri::async_runtime::spawn_blocking(|| {
        let mut errors = Vec::new();
        for host in pi_hosts() {
            let out = Command::new("/usr/bin/ssh")
                .args([
                    "-o", "BatchMode=yes",
                    "-o", "ConnectTimeout=4",
                    "-o", "ControlMaster=auto",
                    "-o", "ControlPath=/tmp/pi-ci-%C",
                    "-o", "ControlPersist=120",
                    &host,
                    REMOTE,
                ])
                .output();
            match out {
                Ok(o) if o.status.success() => {
                    return Ok(Snapshot { host, stdout: String::from_utf8_lossy(&o.stdout).into_owned() });
                }
                Ok(o) => errors.push(format!("{host}: {}", last_line(&o.stderr))),
                Err(e) => errors.push(format!("{host}: {e}")),
            }
        }
        Err(errors.join(" · "))
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn gh_token() -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(|| {
        let o = Command::new(gh_path())
            .args(["auth", "token"])
            .output()
            .map_err(|e| format!("Couldn't run gh ({e}). Is the GitHub CLI installed?"))?;
        if !o.status.success() {
            return Err(format!("gh auth token: {}", last_line(&o.stderr)));
        }
        Ok(String::from_utf8_lossy(&o.stdout).trim().to_string())
    })
    .await
    .map_err(|e| e.to_string())?
}

fn main() {
    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .invoke_handler(tauri::generate_handler![pi_snapshot, gh_token])
        .run(tauri::generate_context!())
        .expect("error while running Pi CI");
}
