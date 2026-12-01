// Pitwall desktop app. The page (../src) does all polling and rendering; this side only
// exposes a few narrow commands:
//   pi_snapshot   — SSH to one of a target's hosts and return its cluster snapshot as JSON
//   gh_token      — the token from `gh auth token`, for GitHub API calls
//   load_config / save_config — the targets, stored as JSON in the app's config folder
//   job_log       — the end of one job's log, via `gh api`
//   live_log      — the log a runner pod is writing for its running job, over SSH
//   update_tray   — the menu bar item's title and right-click menu lines
//   open_main     — bring the main window forward from the menu bar panel
//   log_load / log_append / log_save — the two line-per-record files: finished jobs ("history")
//                    and the hosts' vitals ("health")
//   check_update / install_update — signed updates from GitHub Releases
//   demo_mode     — whether PITWALL_DEMO asks for fictional data
// Hosts and labels are checked here too, so the webview can't pass ssh options.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use serde::{Deserialize, Serialize};
use std::io::Read;
use std::path::{Path, PathBuf};
use std::process::{Command, Output, Stdio};
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};
use tauri::menu::{Menu, MenuItem, PredefinedMenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{
    AppHandle, Manager, PhysicalPosition, RunEvent, WebviewUrl, WebviewWindowBuilder, WindowEvent,
};

/// Bytes of a job log handed to the page (the end is where failures are).
const LOG_TAIL: usize = 400_000;

/// Runs on the target; the same script the browser server uses.
const REMOTE: &str = include_str!("../../pi-snapshot.sh");
const LIVE_LOG: &str = include_str!("../../pi-livelog.sh");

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
            && s.chars()
                .next()
                .is_some_and(|c| c.is_ascii_alphanumeric() || (extra.contains(&'_') && c == '_'))
            && s.chars()
                .all(|c| c.is_ascii_alphanumeric() || extra.contains(&c))
    };
    user.map_or(true, |u| part_ok(u, &['.', '_', '-'], 63)) && part_ok(host, &['.', '-'], 253)
}

fn valid_label(l: &str) -> bool {
    !l.is_empty()
        && l.len() <= 64
        && l.chars().next().is_some_and(|c| c.is_ascii_alphanumeric())
        && l.chars()
            .all(|c| c.is_ascii_alphanumeric() || "._-".contains(c))
}

fn validate(config: &Config) -> Result<(), String> {
    for t in &config.targets {
        if t.name.trim().is_empty() || t.name.len() > 40 {
            return Err("Each target needs a name of up to 40 characters.".into());
        }
        if t.hosts.is_empty() || t.hosts.len() > 4 || !t.hosts.iter().all(|h| valid_host(h)) {
            return Err(format!(
                "{}: hosts must be 1–4 SSH aliases or host names.",
                t.name
            ));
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

/// How long one SSH call may take before it is given up on.
const SSH_TIMEOUT: Duration = Duration::from_secs(20);

/// Run a command on a host over SSH, with a hard time limit: a host that accepts the
/// connection and then hangs must not stall polling.
fn ssh(host: &str, command: &str) -> Result<Output, String> {
    let mut child = Command::new("/usr/bin/ssh")
        .args([
            "-o",
            "BatchMode=yes",
            "-o",
            "ConnectTimeout=4",
            "-o",
            "ServerAliveInterval=5",
            "-o",
            "ServerAliveCountMax=2",
            "-o",
            "ControlMaster=auto",
            "-o",
            "ControlPath=/tmp/pitwall-%C",
            "-o",
            "ControlPersist=120",
            host,
            command,
        ])
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|e| e.to_string())?;
    // Read both pipes on their own threads: a large snapshot would otherwise fill the pipe and block ssh.
    let read = |mut pipe: Box<dyn Read + Send>| {
        std::thread::spawn(move || {
            let mut buf = Vec::new();
            let _ = pipe.read_to_end(&mut buf);
            buf
        })
    };
    let stdout = read(Box::new(child.stdout.take().expect("piped")));
    let stderr = read(Box::new(child.stderr.take().expect("piped")));
    let started = Instant::now();
    let status = loop {
        match child.try_wait().map_err(|e| e.to_string())? {
            Some(status) => break status,
            None if started.elapsed() >= SSH_TIMEOUT => {
                let _ = child.kill();
                let _ = child.wait();
                return Err(format!("no answer within {}s", SSH_TIMEOUT.as_secs()));
            }
            None => std::thread::sleep(Duration::from_millis(40)),
        }
    };
    Ok(Output {
        status,
        stdout: stdout.join().unwrap_or_default(),
        stderr: stderr.join().unwrap_or_default(),
    })
}

fn last_line(bytes: &[u8]) -> String {
    let text = String::from_utf8_lossy(bytes);
    text.trim().lines().last().unwrap_or("failed").to_string()
}

#[tauri::command]
async fn pi_snapshot(hosts: Vec<String>, full: bool) -> Result<Snapshot, String> {
    if hosts.is_empty() || hosts.len() > 4 || !hosts.iter().all(|h| valid_host(h)) {
        return Err("Invalid SSH host.".into());
    }
    tauri::async_runtime::spawn_blocking(move || {
        // FULL=0 lets the script skip what rarely changes; the page reuses its last full snapshot.
        let command = format!("FULL={}\n{REMOTE}", if full { 1 } else { 0 });
        let mut errors = Vec::new();
        for host in hosts {
            match ssh(&host, &command) {
                Ok(o) if o.status.success() => {
                    return Ok(Snapshot {
                        host,
                        stdout: String::from_utf8_lossy(&o.stdout).into_owned(),
                    });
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

/// A GitHub owner or repo name: letters, digits, '.', '_' and '-', not starting with '-' or '.'.
/// A Kubernetes name: lowercase letters, digits and dashes, so it is safe inside a shell command.
fn valid_kube_name(s: &str) -> bool {
    !s.is_empty()
        && s.len() <= 63
        && !s.starts_with('-')
        && !s.ends_with('-')
        && s.chars()
            .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-')
}

#[tauri::command]
async fn live_log(hosts: Vec<String>, namespace: String, pod: String) -> Result<String, String> {
    if hosts.is_empty() || hosts.len() > 4 || !hosts.iter().all(|h| valid_host(h)) {
        return Err("Invalid SSH host.".into());
    }
    if !valid_kube_name(&namespace) || !valid_kube_name(&pod) {
        return Err("Invalid pod name.".into());
    }
    tauri::async_runtime::spawn_blocking(move || {
        let command = format!("NS={namespace} POD={pod}\n{LIVE_LOG}");
        let mut errors = Vec::new();
        for host in hosts {
            match ssh(&host, &command) {
                Ok(o) if o.status.success() => {
                    return Ok(String::from_utf8_lossy(&o.stdout).into_owned())
                }
                Ok(o) => errors.push(last_line(&o.stderr)),
                Err(e) => errors.push(format!("{host}: {e}")),
            }
        }
        Err(errors.join(" · "))
    })
    .await
    .map_err(|e| e.to_string())?
}

fn valid_slug(s: &str) -> bool {
    !s.is_empty()
        && s.len() <= 100
        && !s.starts_with(['-', '.'])
        && s.chars()
            .all(|c| c.is_ascii_alphanumeric() || "._-".contains(c))
}

#[tauri::command]
async fn job_log(owner: String, repo: String, job_id: u64) -> Result<String, String> {
    if !valid_slug(&owner) || !valid_slug(&repo) {
        return Err("Unknown repo.".into());
    }
    tauri::async_runtime::spawn_blocking(move || {
        // Logs carry color codes, which newer gh versions only print when allowed;
        // older ones don't know the flag, so retry without it.
        let path = format!("repos/{owner}/{repo}/actions/jobs/{job_id}/logs");
        let run = |args: &[&str]| Command::new(gh_path()).args(args).output().map_err(|e| format!("Couldn't run gh ({e})."));
        let mut o = run(&["api", "--allow-escape-sequences", &path])?;
        if !o.status.success() && String::from_utf8_lossy(&o.stderr).contains("unknown flag") {
            o = run(&["api", &path])?;
        }
        if !o.status.success() {
            let err = String::from_utf8_lossy(&o.stderr);
            return Err(if err.contains("404") || err.contains("Not Found") {
                "GitHub has no log for this job yet (logs appear once a job finishes, and expire after a while).".into()
            } else {
                last_line(&o.stderr)
            });
        }
        let start = o.stdout.len().saturating_sub(LOG_TAIL);
        Ok(String::from_utf8_lossy(&o.stdout[start..]).into_owned())
    })
    .await
    .map_err(|e| e.to_string())?
}

/// The version of a newer signed release, if there is one.
#[tauri::command]
async fn check_update(app: AppHandle) -> Result<Option<String>, String> {
    use tauri_plugin_updater::UpdaterExt;
    let update = app
        .updater()
        .map_err(|e| e.to_string())?
        .check()
        .await
        .map_err(|e| e.to_string())?;
    Ok(update.map(|u| u.version))
}

/// Download the newer release, verify its signature, install it and restart.
#[tauri::command]
async fn install_update(app: AppHandle) -> Result<(), String> {
    use tauri_plugin_updater::UpdaterExt;
    let update = app
        .updater()
        .map_err(|e| e.to_string())?
        .check()
        .await
        .map_err(|e| e.to_string())?;
    let Some(update) = update else {
        return Err("Pitwall is already up to date.".into());
    };
    update
        .download_and_install(|_, _| {}, || {})
        .await
        .map_err(|e| e.to_string())?;
    app.restart()
}

/// PITWALL_DEMO=1 shows fictional data; PITWALL_DEMO=insights also opens on Insights.
#[tauri::command]
fn demo_mode() -> Option<String> {
    std::env::var("PITWALL_DEMO")
        .ok()
        .filter(|v| !v.is_empty() && v != "0")
}

/// The file behind one of the two record logs. The name is checked, so the page can't reach other files.
fn log_path(app: &AppHandle, name: &str) -> Result<PathBuf, String> {
    match name {
        "history" | "health" => Ok(config_path(app)?.with_file_name(format!("{name}.jsonl"))),
        _ => Err("Unknown log.".into()),
    }
}

/// Each line must be one JSON object on a single line, so the file stays line-delimited.
fn check_lines(lines: &[String]) -> Result<(), String> {
    if lines.len() > 100_000 {
        return Err("Too many lines.".into());
    }
    for l in lines {
        let ok = l.len() <= 20_000
            && !l.contains('\n')
            && serde_json::from_str::<serde_json::Value>(l).is_ok_and(|v| v.is_object());
        if !ok {
            return Err("Lines must be single-line JSON objects.".into());
        }
    }
    Ok(())
}

#[tauri::command]
fn log_load(app: AppHandle, name: String) -> Result<String, String> {
    match std::fs::read_to_string(log_path(&app, &name)?) {
        Ok(text) => Ok(text),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(String::new()),
        Err(e) => Err(e.to_string()),
    }
}

#[tauri::command]
fn log_append(app: AppHandle, name: String, lines: Vec<String>) -> Result<(), String> {
    use std::io::Write;
    check_lines(&lines)?;
    let mut f = std::fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(log_path(&app, &name)?)
        .map_err(|e| e.to_string())?;
    for l in &lines {
        writeln!(f, "{l}").map_err(|e| e.to_string())?;
    }
    Ok(())
}

/// Replace the whole file (used after pruning old records).
#[tauri::command]
fn log_save(app: AppHandle, name: String, lines: Vec<String>) -> Result<(), String> {
    check_lines(&lines)?;
    let path = log_path(&app, &name)?;
    let tmp = path.with_extension("jsonl.tmp");
    let mut text = lines.join("\n");
    if !text.is_empty() {
        text.push('\n');
    }
    std::fs::write(&tmp, text).map_err(|e| e.to_string())?;
    std::fs::rename(&tmp, &path).map_err(|e| e.to_string())
}

fn tray_menu(app: &AppHandle, lines: &[String]) -> tauri::Result<Menu<tauri::Wry>> {
    let menu = Menu::new(app)?;
    for (i, line) in lines.iter().take(12).enumerate() {
        let text: String = line.chars().take(80).collect();
        menu.append(&MenuItem::with_id(
            app,
            format!("info-{i}"),
            text,
            false,
            None::<&str>,
        )?)?;
    }
    if !lines.is_empty() {
        menu.append(&PredefinedMenuItem::separator(app)?)?;
    }
    menu.append(&MenuItem::with_id(
        app,
        "open",
        "Open Pitwall",
        true,
        None::<&str>,
    )?)?;
    menu.append(&MenuItem::with_id(
        app,
        "quit",
        "Quit Pitwall",
        true,
        Some("CmdOrCtrl+Q"),
    )?)?;
    Ok(menu)
}

#[tauri::command]
fn update_tray(app: AppHandle, title: String, lines: Vec<String>) -> Result<(), String> {
    let Some(tray) = app.tray_by_id("main") else {
        return Ok(());
    };
    let title: String = title.chars().take(24).collect();
    tray.set_title(Some(title)).map_err(|e| e.to_string())?;
    let menu = tray_menu(&app, &lines).map_err(|e| e.to_string())?;
    tray.set_menu(Some(menu)).map_err(|e| e.to_string())
}

/// When the panel last hid itself, so the click that took its focus doesn't reopen it.
static PANEL_HIDDEN_AT: AtomicU64 = AtomicU64::new(0);

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |d| d.as_millis() as u64)
}

/// Show the panel centred under the menu bar item, or hide it if it is open.
fn toggle_panel(app: &AppHandle, rect: tauri::Rect) {
    let Some(panel) = app.get_webview_window("panel") else {
        return;
    };
    if panel.is_visible().unwrap_or(false) {
        let _ = panel.hide();
        return;
    }
    if now_ms().saturating_sub(PANEL_HIDDEN_AT.load(Ordering::Relaxed)) < 300 {
        return;
    }
    let scale = panel.scale_factor().unwrap_or(1.0);
    let at = rect.position.to_physical::<f64>(scale);
    let item = rect.size.to_physical::<f64>(scale);
    let width = panel.outer_size().map_or(420.0 * scale, |s| s.width as f64);
    let x = (at.x + item.width / 2.0 - width / 2.0).max(8.0 * scale);
    let _ = panel.set_position(PhysicalPosition::new(x, at.y + item.height + 6.0 * scale));
    let _ = panel.show();
    let _ = panel.set_focus();
}

#[tauri::command]
fn open_main(app: AppHandle) {
    if let Some(panel) = app.get_webview_window("panel") {
        let _ = panel.hide();
    }
    show_window(&app);
}

fn show_window(app: &AppHandle) {
    if let Some(w) = app.get_webview_window("main") {
        let _ = w.show();
        let _ = w.unminimize();
        let _ = w.set_focus();
    }
}

#[tauri::command]
fn load_config(app: tauri::AppHandle) -> Result<Config, String> {
    let path = config_path(&app)?;
    match std::fs::read_to_string(&path) {
        Ok(text) => serde_json::from_str(&text).map_err(|e| {
            // Set the damaged file aside, so the next save can't overwrite the only copy of the targets.
            let aside = path.with_extension(format!("json.damaged-{}", now_ms() / 1000));
            let _ = std::fs::copy(&path, &aside);
            format!(
                "Couldn't read your targets ({e}). A copy of the file is at {}.",
                aside.display()
            )
        }),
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
        .plugin(tauri_plugin_updater::Builder::new().build())
        .invoke_handler(tauri::generate_handler![
            pi_snapshot,
            gh_token,
            load_config,
            save_config,
            job_log,
            live_log,
            update_tray,
            log_load,
            log_append,
            log_save,
            check_update,
            install_update,
            demo_mode,
            open_main
        ])
        .setup(|app| {
            let menu = tray_menu(app.handle(), &[])?;
            TrayIconBuilder::with_id("main")
                .icon_templated(tauri::image::Image::from_bytes(include_bytes!(
                    "../icons/tray.png"
                ))?)
                .tooltip("Pitwall")
                .menu(&menu)
                .show_menu_on_left_click(false) // left click opens the panel, right click the menu
                .on_tray_icon_event(|tray, event| {
                    if let TrayIconEvent::Click {
                        button: MouseButton::Left,
                        button_state: MouseButtonState::Up,
                        rect,
                        ..
                    } = event
                    {
                        toggle_panel(tray.app_handle(), rect);
                    }
                })
                .on_menu_event(|app, event| match event.id.as_ref() {
                    "open" => show_window(app),
                    "quit" => app.exit(0),
                    _ => {}
                })
                .build(app)?;
            WebviewWindowBuilder::new(app, "panel", WebviewUrl::App("panel.html".into()))
                .title("Pitwall")
                .inner_size(420.0, 560.0)
                .decorations(false)
                .transparent(true)
                .resizable(false)
                .always_on_top(true)
                .skip_taskbar(true)
                .visible_on_all_workspaces(true)
                .visible(false)
                .build()?;
            Ok(())
        })
        // Closing the window keeps Pitwall in the menu bar; Quit is in the tray menu and ⌘Q.
        .on_window_event(|window, event| match event {
            WindowEvent::CloseRequested { api, .. } => {
                api.prevent_close();
                let _ = window.hide();
            }
            // The panel goes away as soon as you click elsewhere.
            WindowEvent::Focused(false) if window.label() == "panel" => {
                PANEL_HIDDEN_AT.store(now_ms(), Ordering::Relaxed);
                let _ = window.hide();
            }
            _ => {}
        })
        .build(tauri::generate_context!())
        .expect("error while running Pitwall")
        .run(|app, event| {
            #[cfg(target_os = "macos")]
            if let RunEvent::Reopen { .. } = event {
                show_window(app);
            }
            #[cfg(not(target_os = "macos"))]
            let _ = (app, event);
        });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn kube_names() {
        for ok in ["arc-aftur", "pi-k3s-runner-f2l62", "a", "n1"] {
            assert!(valid_kube_name(ok), "{ok}");
        }
        for bad in [
            "", "-x", "x-", "Arc", "a b", "a;rm", "a$(id)", "a\nb", "a.b", "a/b",
        ] {
            assert!(!valid_kube_name(bad), "{bad:?}");
        }
    }

    #[test]
    fn hosts() {
        for ok in [
            "my-pi",
            "my-pi-local",
            "pi.local",
            "me@pi.local",
            "build_bot@192.0.2.10",
        ] {
            assert!(valid_host(ok), "{ok}");
        }
        for bad in [
            "",
            "-oProxyCommand=sh",
            "a b",
            "pi;rm",
            "@pi",
            "me@-x",
            "pi\nhost",
            "me@@pi",
        ] {
            assert!(!valid_host(bad), "{bad:?}");
        }
    }

    #[test]
    fn history_lines() {
        assert!(check_lines(&[r#"{"id":1,"repo":"a/b"}"#.into()]).is_ok());
        for bad in ["[1]", "not json", "{\"a\":1}\n{\"b\":2}", "\"str\""] {
            assert!(check_lines(&[bad.to_string()]).is_err(), "{bad:?}");
        }
    }

    #[test]
    fn slugs() {
        for ok in ["acme", "my-repo", "Repo_1.2"] {
            assert!(valid_slug(ok), "{ok}");
        }
        for bad in ["", "-x", ".hidden", "a/b", "a b", "a;b", "../x"] {
            assert!(!valid_slug(bad), "{bad:?}");
        }
    }

    #[test]
    fn labels() {
        assert!(valid_label("pi-k3s"));
        assert!(!valid_label("-x") && !valid_label("a b") && !valid_label(""));
    }
}
