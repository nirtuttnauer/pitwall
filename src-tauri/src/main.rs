// Pitwall desktop app. The page (../src) does all polling and rendering; this side only
// exposes a few narrow commands:
//   pi_snapshot   — SSH to one of a target's hosts and return its cluster snapshot as JSON
//   gh_token      — the token from `gh auth token`, for GitHub API calls
//   load_config / save_config — the targets, stored as JSON in the app's config folder
// Hosts and labels are checked here too, so the webview can't pass ssh options.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};
use std::process::Command;
use tauri::Manager;

/// Runs on the target; the same script the browser server uses.
const REMOTE: &str = include_str!("../../pi-snapshot.sh");

#[derive(Serialize)]
struct Snapshot {
    host: String,
    stdout: String,
}

#[derive(Serialize, Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
struct Target {
    id: String,
    name: String,
    hosts: Vec<String>,
    label: String,
    slots_per_node: Option<u32>,
    enabled: bool,
}

#[derive(Serialize, Deserialize, Default)]
struct Config {
    targets: Vec<Target>,
}

/// An SSH alias, host name or user@host. Never starts with '-', so ssh can't read it as an option.
fn valid_host(h: &str) -> bool {
    let (user, host) = match h.split_once('@') {
        Some((u, rest)) => (Some(u), rest),
        None => (None, h),
    };
    let part_ok = |s: &str, extra: &[char], max: usize| {
        !s.is_empty()
            && s.len() <= max
            && s.chars().next().is_some_and(|c| c.is_ascii_alphanumeric() || (extra.contains(&'_') && c == '_'))
            && s.chars().all(|c| c.is_ascii_alphanumeric() || extra.contains(&c))
    };
    user.map_or(true, |u| part_ok(u, &['.', '_', '-'], 63)) && part_ok(host, &['.', '-'], 253)
}

fn valid_label(l: &str) -> bool {
    !l.is_empty()
        && l.len() <= 64
        && l.chars().next().is_some_and(|c| c.is_ascii_alphanumeric())
        && l.chars().all(|c| c.is_ascii_alphanumeric() || "._-".contains(c))
}

fn validate(config: &Config) -> Result<(), String> {
    for t in &config.targets {
        if t.name.trim().is_empty() || t.name.len() > 40 {
            return Err("Each target needs a name of up to 40 characters.".into());
        }
        if t.hosts.is_empty() || t.hosts.len() > 4 || !t.hosts.iter().all(|h| valid_host(h)) {
            return Err(format!("{}: hosts must be 1–4 SSH aliases or host names.", t.name));
        }
        if !valid_label(&t.label) {
            return Err(format!("{}: the runner label isn't valid.", t.name));
        }
        if t.slots_per_node.is_some_and(|n| n == 0 || n > 32) {
            return Err(format!("{}: bays per node must be 1–32.", t.name));
        }
    }
    Ok(())
}

fn config_path(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    let dir = app.path().app_config_dir().map_err(|e| e.to_string())?;
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    Ok(dir.join("config.json"))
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
async fn pi_snapshot(hosts: Vec<String>) -> Result<Snapshot, String> {
    if hosts.is_empty() || hosts.len() > 4 || !hosts.iter().all(|h| valid_host(h)) {
        return Err("Invalid SSH host.".into());
    }
    tauri::async_runtime::spawn_blocking(move || {
        let mut errors = Vec::new();
        for host in hosts {
            let out = Command::new("/usr/bin/ssh")
                .args([
                    "-o", "BatchMode=yes",
                    "-o", "ConnectTimeout=4",
                    "-o", "ControlMaster=auto",
                    "-o", "ControlPath=/tmp/pitwall-%C",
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

#[tauri::command]
fn load_config(app: tauri::AppHandle) -> Result<Config, String> {
    let path = config_path(&app)?;
    match std::fs::read_to_string(&path) {
        Ok(text) => serde_json::from_str(&text).map_err(|e| format!("{}: {e}", path.display())),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(Config::default()),
        Err(e) => Err(e.to_string()),
    }
}

#[tauri::command]
fn save_config(app: tauri::AppHandle, config: Config) -> Result<(), String> {
    validate(&config)?;
    let path = config_path(&app)?;
    let tmp = path.with_extension("json.tmp");
    let text = serde_json::to_string_pretty(&config).map_err(|e| e.to_string())?;
    std::fs::write(&tmp, text).map_err(|e| e.to_string())?;
    std::fs::rename(&tmp, &path).map_err(|e| e.to_string())
}

fn main() {
    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_notification::init())
        .invoke_handler(tauri::generate_handler![pi_snapshot, gh_token, load_config, save_config])
        .run(tauri::generate_context!())
        .expect("error while running Pitwall");
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn hosts() {
        for ok in ["my-pi", "my-pi-local", "pi.local", "me@pi.local", "build_bot@192.0.2.10"] {
            assert!(valid_host(ok), "{ok}");
        }
        for bad in ["", "-oProxyCommand=sh", "a b", "pi;rm", "@pi", "me@-x", "pi\nhost", "me@@pi"] {
            assert!(!valid_host(bad), "{bad:?}");
        }
    }

    #[test]
    fn labels() {
        assert!(valid_label("pi-k3s"));
        assert!(!valid_label("-x") && !valid_label("a b") && !valid_label(""));
    }
}
