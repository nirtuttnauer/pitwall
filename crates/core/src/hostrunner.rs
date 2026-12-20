//! This machine as a runner: register the computer Pitwall runs on as a self-hosted GitHub
//! Actions runner, keep it running, read its CPU and memory, and remove it cleanly. The same
//! steps, names and runners.json as the browser server's src/hostrunner.js and
//! src/hostrunner-local.js, so the desktop app, the CLI and the server see the same runners.
//!
//! For one runner:
//!   1. ask GitHub for a registration token through `gh` (the login Pitwall already uses)
//!   2. download the runner for this OS and CPU from actions/runner's releases, and check its SHA-256
//!   3. unpack it and run config.sh with the name and labels
//!   4. run it as a service: launchd on macOS (svc.sh), a systemd user unit on Linux, or a process
//!      Pitwall starts again when it starts, where neither is there (Windows, containers)
//!
//! Removing stops the service, unregisters it with a removal token, and deletes its folder.
//! Every name that reaches a command line is checked first; the runner is never told it may run
//! as root.

mod records;
mod request;
mod service;
mod vitals;
pub use records::*;
use records::{home, save_records};
pub use request::*;
pub use service::*;
use service::{alive, spawn_detached, start_service, stop_service};
use vitals::read_vitals;
pub use vitals::*;

use crate::config::{valid_label, valid_repo, Target};
use crate::gh::gh_path;
use crate::ssh::{last_line, quiet_command};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::BTreeMap;
use std::io::Read;
use std::path::{Path, PathBuf};
use std::process::{Command, Output, Stdio};
use std::sync::Mutex;
use std::time::{Duration, Instant};

pub const RUNNER_REPO: &str = "actions/runner";
/// Runners per request: one per repo.
pub const MAX_REPOS: usize = 5;
pub const MAX_LABELS: usize = 10;
/// The "Any machine" target that shows these runners on Now.
pub const TARGET_NAME: &str = "This machine";
pub const DEFAULT_LABEL: &str = "pitwall-local";
/// How long one step (a download, config.sh, the service) may take.
const STEP: Duration = Duration::from_secs(10 * 60);

/// A runner's name: letters, digits, '.', '_' and '-', up to 64, starting with a letter or digit.
pub fn valid_name(s: &str) -> bool {
    valid_label(s)
}

fn valid_org(s: &str) -> bool {
    !s.is_empty()
        && s.len() <= 39
        && !s.starts_with('-')
        && !s.ends_with('-')
        && s.chars().all(|c| c.is_ascii_alphanumeric() || c == '-')
}

fn valid_group(s: &str) -> bool {
    !s.is_empty()
        && s.len() <= 80
        && s.chars().next().is_some_and(|c| c.is_ascii_alphanumeric())
        && s.chars()
            .all(|c| c.is_ascii_alphanumeric() || " ._-".contains(c))
}

/// The runner build for this machine, as actions/runner names its downloads; Rust's
/// std::env::consts names go in. None where GitHub publishes no runner.
pub fn platform(os: &str, arch: &str) -> Option<String> {
    let os = match os {
        "linux" => "linux",
        "macos" => "osx",
        "windows" => "win",
        _ => return None,
    };
    let cpu = match arch {
        "x86_64" => "x64",
        "aarch64" => "arm64",
        "arm" => "arm",
        _ => return None,
    };
    if cpu == "arm" && os != "linux" {
        return None;
    }
    Some(format!("{os}-{cpu}"))
}

/// A runner name from the host name: "Nirs-MacBook-Pro.local" -> "Nirs-MacBook-Pro".
pub fn default_name(hostname: &str) -> String {
    let first = hostname.split('.').next().unwrap_or("");
    let mut out = String::new();
    let mut dash = false;
    for c in first.chars() {
        if c.is_ascii_alphanumeric() || "._-".contains(c) {
            out.push(c);
            dash = false;
        } else if !dash {
            out.push('-');
            dash = true;
        }
    }
    let out: String = out
        .trim_start_matches(|c: char| !c.is_ascii_alphanumeric())
        .chars()
        .take(64)
        .collect();
    if out.is_empty() {
        "pitwall-host".into()
    } else {
        out
    }
}

/// A list from the page (a comma-separated string) or the CLI (an array).
fn list(v: &Value) -> Vec<String> {
    let items: Vec<String> = match v {
        Value::Array(a) => a
            .iter()
            .map(|x| {
                x.as_str()
                    .map(String::from)
                    .unwrap_or_else(|| x.to_string())
            })
            .collect(),
        Value::Null => vec![],
        Value::String(s) => s.split(',').map(String::from).collect(),
        other => other.to_string().split(',').map(String::from).collect(),
    };
    let mut out: Vec<String> = Vec::new();
    for s in items {
        let s = s.trim();
        let s = s.strip_prefix("https://github.com/").unwrap_or(s);
        let s = s.trim_end_matches('/').to_string();
        if !s.is_empty() && !out.contains(&s) {
            out.push(s);
        }
    }
    out
}

fn text(v: &Value) -> String {
    v.as_str().unwrap_or("").trim().to_string()
}

/// The targets after registering: an "Any machine" target called "This machine" for the label,
/// watching the repos. A GitHub target that already has the label gains the repos instead.
/// None when nothing changes.
pub fn add_host_target(
    targets: &[Target],
    label: &str,
    watch: &[String],
    id: &str,
) -> Option<Vec<Target>> {
    let mut next = targets.to_vec();
    if let Some(same) = next.iter_mut().find(|t| t.is_github() && t.label == label) {
        let before = same.repos.len();
        for r in watch {
            if !same.repos.contains(r) {
                same.repos.push(r.clone());
            }
        }
        return (same.repos.len() != before).then_some(next);
    }
    next.push(Target {
        id: id.into(),
        name: TARGET_NAME.into(),
        source: "github".into(),
        hosts: vec![],
        repos: watch.to_vec(),
        group: String::new(),
        instance: false,
        host: String::new(),
        label: label.into(),
        slots_per_node: None,
        enabled: true,
    });
    Some(next)
}

/// The targets after removing a runner: "This machine" goes once no runner registered here still
/// has its label. A target you made or renamed yourself stays. None when nothing changes.
pub fn drop_host_target(
    targets: &[Target],
    label: &str,
    remaining: &[Record],
) -> Option<Vec<Target>> {
    if remaining.iter().any(|r| r.label == label) {
        return None;
    }
    let next: Vec<Target> = targets
        .iter()
        .filter(|t| !(t.is_github() && t.label == label && t.name == TARGET_NAME))
        .cloned()
        .collect();
    (next.len() != targets.len()).then_some(next)
}

/// A new target id, like the page's newTarget().
pub fn new_target_id() -> String {
    let ms = crate::now_ms().max(0) as u64;
    let mut n = ms;
    let mut s = String::new();
    while n > 0 {
        let d = (n % 36) as u32;
        s.insert(0, std::char::from_digit(d, 36).unwrap_or('0'));
        n /= 36;
    }
    format!("t{s}{:04x}", std::process::id() & 0xffff)
}

// ---- Registering, running and removing ----

static BUSY: Mutex<Option<String>> = Mutex::new(None);
static LAST_CPU: Mutex<Option<(u64, u64)>> = Mutex::new(None);

fn this_platform() -> Option<String> {
    platform(std::env::consts::OS, std::env::consts::ARCH)
}

pub fn hostname() -> String {
    static HOSTNAME: std::sync::OnceLock<String> = std::sync::OnceLock::new();
    HOSTNAME
        .get_or_init(|| {
            let from_cmd = quiet_command("hostname")
                .stdin(Stdio::null())
                .output()
                .ok()
                .filter(|o| o.status.success())
                .map(|o| String::from_utf8_lossy(&o.stdout).trim().to_string())
                .filter(|h| !h.is_empty());
            from_cmd
                .or_else(|| std::env::var("COMPUTERNAME").ok())
                .or_else(|| std::env::var("HOSTNAME").ok())
                .unwrap_or_default()
        })
        .clone()
}

fn is_root() -> bool {
    static ROOT: std::sync::OnceLock<bool> = std::sync::OnceLock::new();
    *ROOT.get_or_init(|| {
        if cfg!(windows) {
            return false;
        }
        quiet_command("id")
            .arg("-u")
            .stdin(Stdio::null())
            .output()
            .is_ok_and(|o| String::from_utf8_lossy(&o.stdout).trim() == "0")
    })
}

/// Why this machine can't take a runner from here, or None when it can.
fn unavailable() -> Option<String> {
    if std::env::var("PITWALL_HOST_RUNNER").is_ok_and(|v| v == "0") {
        return Some("Turned off here (PITWALL_HOST_RUNNER=0).".into());
    }
    if std::env::var_os("KUBERNETES_SERVICE_HOST").is_some_and(|v| !v.is_empty()) {
        return Some(
            "Pitwall runs as a pod in a cluster here: give repos runners with Add repo instead."
                .into(),
        );
    }
    if this_platform().is_none() {
        return Some(format!(
            "GitHub publishes no runner for {} on {}.",
            std::env::consts::OS,
            std::env::consts::ARCH
        ));
    }
    if is_root() {
        return Some("Pitwall runs as root here, and the runner refuses to run as root.".into());
    }
    None
}

/// Runs a command to the end, or for STEP at most, with its output.
fn run(mut cmd: Command) -> Result<Output, String> {
    let mut child = cmd
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|e| e.to_string())?;
    let mut out = child.stdout.take().expect("piped");
    let mut err = child.stderr.take().expect("piped");
    let o = std::thread::spawn(move || {
        let mut b = Vec::new();
        let _ = out.read_to_end(&mut b);
        b
    });
    let e = std::thread::spawn(move || {
        let mut b = Vec::new();
        let _ = err.read_to_end(&mut b);
        b
    });
    let started = Instant::now();
    let status = loop {
        match child.try_wait().map_err(|e| e.to_string())? {
            Some(s) => break s,
            None if started.elapsed() >= STEP => {
                let _ = child.kill();
                let _ = child.wait();
                return Err(format!("gave up after {} minutes", STEP.as_secs() / 60));
            }
            None => std::thread::sleep(Duration::from_millis(100)),
        }
    };
    Ok(Output {
        status,
        stdout: o.join().unwrap_or_default(),
        stderr: e.join().unwrap_or_default(),
    })
}

fn ok(cmd: Command, what: &str) -> Result<Output, String> {
    let o = run(cmd).map_err(|e| format!("{what}: {e}"))?;
    if o.status.success() {
        Ok(o)
    } else {
        let why = match last_line(&o.stderr) {
            l if l.is_empty() => last_line(&o.stdout),
            l => l,
        };
        Err(format!("{what}: {why}"))
    }
}

/// One GitHub API call through `gh`, parsed.
fn api(method: &str, path: &str) -> Result<Value, String> {
    let mut cmd = quiet_command(&gh_path());
    cmd.args(["api", "--method", method, path]);
    let o = run(cmd).map_err(|e| format!("Couldn't run gh ({e}). Is the GitHub CLI installed?"))?;
    if !o.status.success() {
        let why = last_line(&o.stderr);
        return Err(
            if why.contains("403") || why.contains("404") || why.contains("Not Found") {
                format!("GitHub said \"{why}\" for {path}: this needs admin rights there.")
            } else {
                format!("GitHub said \"{why}\" for {path}.")
            },
        );
    }
    serde_json::from_slice(&o.stdout).map_err(|e| format!("{path}: {e}"))
}

/// The runner's own scripts, never told they may run as root.
fn script(dir: &Path, name: &str, args: &[String]) -> Command {
    let mut cmd = if cfg!(windows) {
        let mut c = quiet_command("cmd.exe");
        c.args(["/d", "/s", "/c", &format!("{name}.cmd")]);
        c
    } else {
        quiet_command(&dir.join(format!("{name}.sh")).to_string_lossy())
    };
    cmd.args(args)
        .current_dir(dir)
        .env_remove("RUNNER_ALLOW_RUNASROOT");
    cmd
}

/// What the settings page shows: whether it can be used here, and the runners registered.
pub fn status() -> Value {
    let host = hostname();
    let why = unavailable();
    json!({
        "available": why.is_none(),
        "reason": why,
        "platform": this_platform(),
        "hostname": host,
        "defaultName": default_name(&host),
        "busy": BUSY.lock().map(|b| b.clone()).unwrap_or(None),
        "runners": records().iter().map(|r| {
            let mut v = serde_json::to_value(r).unwrap_or(Value::Null);
            v["running"] = if r.service == "process" { json!(r.pid.is_some_and(alive)) } else { Value::Null };
            v
        }).collect::<Vec<_>>(),
    })
}

struct Checked {
    request: Request,
    errors: BTreeMap<String, String>,
    reasons: Vec<String>,
}

fn check_typed(input: &Value) -> Result<Checked, String> {
    if let Some(why) = unavailable() {
        return Err(why);
    }
    let (request, errors) = check_request(input, &hostname());
    if !errors.is_empty() {
        return Ok(Checked {
            request,
            errors,
            reasons: vec![],
        });
    }
    let taken: Vec<String> = records().iter().map(|r| r.name.to_lowercase()).collect();
    if let Some(c) = instances(&request)
        .into_iter()
        .find(|i| taken.contains(&i.name.to_lowercase()))
    {
        return Ok(Checked {
            request,
            errors: BTreeMap::from([(
                "name".to_string(),
                format!("This machine already has a runner called {}.", c.name),
            )]),
            reasons: vec![],
        });
    }
    let reasons = if request.scope == "repos" {
        let seen: Vec<RepoSeen> = request
            .repos
            .iter()
            .map(|full| RepoSeen {
                full: full.clone(),
                private: api("GET", &format!("repos/{full}"))
                    .ok()
                    .and_then(|v| v["private"].as_bool()),
            })
            .collect();
        exposure(&seen, None)
    } else {
        let group = api(
            "GET",
            &format!("orgs/{}/actions/runner-groups?per_page=100", request.org),
        )
        .and_then(|v| pick_group(&v, &request.group));
        if let Err(e) = &group {
            if !request.group.is_empty() && !e.contains("admin rights") {
                return Ok(Checked {
                    request,
                    errors: BTreeMap::from([("group".to_string(), e.clone())]),
                    reasons: vec![],
                });
            }
        }
        exposure(&[], Some(&group))
    };
    Ok(Checked {
        request,
        errors: BTreeMap::new(),
        reasons,
    })
}

/// Checks a request and what it would expose, without registering anything:
/// { request, errors, reasons }.
pub fn check(input: &Value) -> Result<Value, String> {
    let c = check_typed(input)?;
    Ok(json!({ "request": c.request, "errors": c.errors, "reasons": c.reasons }))
}

fn sha256_file(path: &Path) -> Result<String, String> {
    use sha2::{Digest, Sha256};
    let mut f = std::fs::File::open(path).map_err(|e| e.to_string())?;
    let mut h = Sha256::new();
    let mut buf = vec![0u8; 1 << 16];
    loop {
        let n = f.read(&mut buf).map_err(|e| e.to_string())?;
        if n == 0 {
            break;
        }
        h.update(&buf[..n]);
    }
    Ok(h.finalize().iter().map(|b| format!("{b:02x}")).collect())
}

/// Downloads the asset with `gh release download` and checks its SHA-256.
fn download(asset: &Asset, into: &Path, say: &mut dyn FnMut(String)) -> Result<PathBuf, String> {
    say(format!("Downloading the runner {}…", asset.version));
    let mut cmd = quiet_command(&gh_path());
    cmd.args([
        "release",
        "download",
        &format!("v{}", asset.version),
        "--repo",
        RUNNER_REPO,
        "--pattern",
        &asset.name,
        "--dir",
    ])
    .arg(into);
    ok(cmd, "The runner's download failed")?;
    let path = into.join(&asset.name);
    let got = sha256_file(&path)?;
    if got != asset.sha256 {
        let _ = std::fs::remove_file(&path);
        return Err(format!(
            "The runner's download doesn't match its published checksum (got {}…). Nothing was installed.",
            &got[..12]
        ));
    }
    say("Checksum matches the one GitHub publishes.".into());
    Ok(path)
}

struct Busy;
impl Busy {
    fn take(what: String) -> Result<Busy, String> {
        let mut b = BUSY.lock().map_err(|e| e.to_string())?;
        if let Some(now) = b.as_ref() {
            return Err(format!("Still working on {now}."));
        }
        *b = Some(what);
        Ok(Busy)
    }
    fn rename(&self, what: String) {
        if let Ok(mut b) = BUSY.lock() {
            *b = Some(what);
        }
    }
}
impl Drop for Busy {
    fn drop(&mut self) {
        if let Ok(mut b) = BUSY.lock() {
            *b = None;
        }
    }
}

/// Registers the runner(s) a request asks for. `on_line` gets each step; returns the last.
/// A request that check() found risky only goes ahead with acceptPublic.
/// Also returns what was registered, so the caller can show it (the CLI adds a target).
pub fn add(
    input: &Value,
    mut on_line: impl FnMut(String),
) -> Result<(String, Vec<Record>), String> {
    let busy = Busy::take("a runner request".into())?;
    let checked = check_typed(input)?;
    if let Some((_, e)) = checked.errors.iter().next() {
        return Err(e.clone());
    }
    let request = checked.request;
    if let Some(first) = checked.reasons.first() {
        if !request.accept_public {
            return Err(format!("{first} Confirm that you accept this to go on."));
        }
    }
    let made = instances(&request);
    busy.rename(
        made.iter()
            .map(|i| i.name.as_str())
            .collect::<Vec<_>>()
            .join(", "),
    );
    let platform = this_platform().ok_or("No runner for this machine.")?;
    let mut last = String::new();
    let mut say = |l: String| {
        last = l.clone();
        on_line(l);
    };
    say("Finding the current runner release…".into());
    let asset = pick_asset(
        &api("GET", &format!("repos/{RUNNER_REPO}/releases/latest"))?,
        &platform,
    )?;
    let base = base_dir();
    let downloads = base.join(".downloads");
    let _ = std::fs::remove_dir_all(&downloads);
    std::fs::create_dir_all(&downloads).map_err(|e| e.to_string())?;
    let result = (|| {
        let archive = download(&asset, &downloads, &mut say)?;
        let mut done = vec![];
        for inst in &made {
            let dir = base.join(&inst.name);
            let _ = std::fs::remove_dir_all(&dir);
            std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
            say(format!("Unpacking into {}…", dir.display()));
            let mut tar = quiet_command("tar");
            tar.arg(if cfg!(windows) { "-xf" } else { "-xzf" })
                .arg(&archive)
                .arg("-C")
                .arg(&dir);
            ok(tar, "tar")?;
            let target = inst.repo.clone().or(inst.org.clone()).unwrap_or_default();
            say(format!("Registering {} with {target}…", inst.name));
            let reg = api(
                "POST",
                &format!("{}/actions/runners/registration-token", inst.api),
            )?;
            let token = reg["token"]
                .as_str()
                .ok_or("GitHub gave no registration token.")?;
            if let Err(e) = ok(
                script(&dir, "config", &config_args(inst, &request, token)),
                "config",
            ) {
                let _ = std::fs::remove_dir_all(&dir);
                return Err(format!(
                    "config {}: {}",
                    inst.name,
                    e.trim_start_matches("config: ")
                ));
            }
            let (service, pid) = start_service(&inst.name, &dir, &mut say)?;
            let record = Record {
                name: inst.name.clone(),
                url: inst.url.clone(),
                repo: inst.repo.clone(),
                org: inst.org.clone(),
                group: inst
                    .org
                    .as_ref()
                    .filter(|_| !request.group.is_empty())
                    .map(|_| request.group.clone()),
                labels: request.labels.clone(),
                label: request.labels[0].clone(),
                watch: request.watch.clone(),
                dir: dir.to_string_lossy().into_owned(),
                platform: platform.clone(),
                version: asset.version.clone(),
                at: crate::now_ms(),
                service,
                pid,
            };
            let mut all = records();
            all.push(record.clone());
            save_records(&all)?;
            done.push(record);
        }
        Ok(done)
    })();
    let _ = std::fs::remove_dir_all(&downloads);
    let done = result?;
    let names: Vec<&str> = done.iter().map(|r| r.name.as_str()).collect();
    say(format!(
        "{} {} registered. Workflows reach it with runs-on: [self-hosted, {}].",
        names.join(", "),
        if done.len() > 1 { "are" } else { "is" },
        request.labels[0]
    ));
    Ok((last, done))
}

/// Stops, unregisters and deletes one runner Pitwall registered here. Returns the last line and
/// the removed record.
pub fn remove(name: &str, mut on_line: impl FnMut(String)) -> Result<(String, Record), String> {
    if !valid_name(name) {
        return Err("That isn't a runner name.".into());
    }
    // Lock before reading: a list read now and saved later must not undo an add or remove
    // that finished in between.
    let _busy = Busy::take(name.into())?;
    let all = records();
    let r = all
        .iter()
        .find(|x| x.name == name)
        .cloned()
        .ok_or_else(|| format!("Pitwall didn't register a runner called {name} here."))?;
    let mut last = String::new();
    let mut say = |l: String| {
        last = l.clone();
        on_line(l);
    };
    stop_service(&r, &mut say);
    let path = match (&r.repo, &r.org) {
        (Some(repo), _) => format!("repos/{repo}"),
        (_, Some(org)) => format!("orgs/{org}"),
        _ => String::new(),
    };
    let unregistered = api("POST", &format!("{path}/actions/runners/remove-token")).and_then(|v| {
        let t = v["token"]
            .as_str()
            .ok_or("GitHub gave no removal token.")?
            .to_string();
        ok(
            script(
                Path::new(&r.dir),
                "config",
                &["remove".into(), "--token".into(), t],
            ),
            "config remove",
        )
    });
    match unregistered {
        Ok(_) => say(format!(
            "Unregistered {name} from {}.",
            r.repo.clone().or(r.org.clone()).unwrap_or_default()
        )),
        Err(e) => say(format!(
            "Couldn't unregister it on GitHub ({e}). It shows there as offline until you remove it in the repo's Settings › Actions › Runners."
        )),
    }
    // Only ever a folder under base, named by a checked runner name.
    let _ = std::fs::remove_dir_all(base_dir().join(name));
    save_records(
        &all.iter()
            .filter(|x| x.name != name)
            .cloned()
            .collect::<Vec<_>>(),
    )?;
    say(format!("Removed {name} and its files from this machine."));
    Ok((last, r))
}

/// The runners registered here and this machine's CPU and memory, for the poller (see
/// withLocal in src/hostrunner.js); null when none are registered.
pub fn live() -> Value {
    let list = records();
    if list.is_empty() {
        return Value::Null;
    }
    let usage = read_vitals().map(|v| {
        let busy = match v.times {
            Some(t) => {
                let mut last = LAST_CPU.lock().ok();
                let prev = last.as_ref().and_then(|l| **l);
                if let Some(l) = last.as_mut() {
                    **l = Some(t);
                }
                busy_between(prev, t)
            }
            None => v.busy,
        };
        json!({ "cores": v.cores, "busy": busy, "mem": v.mem, "memUsed": v.mem_used })
    });
    json!({
        "runners": list.iter().map(|r| json!({ "name": r.name, "label": r.label })).collect::<Vec<_>>(),
        "usage": usage,
    })
}

/// Starts again the runners Pitwall itself runs (no launchd or systemd here), after a restart.
pub fn resume() {
    if unavailable().is_some() {
        return;
    }
    // Same lock as add and remove: resuming writes runners.json too.
    let Ok(_busy) = Busy::take("resuming runners".into()) else {
        return;
    };
    let mut all = records();
    let mut changed = false;
    for r in all.iter_mut() {
        if r.service != "process" || r.pid.is_some_and(alive) {
            continue;
        }
        if let Ok(pid) = spawn_detached(Path::new(&r.dir)) {
            r.pid = Some(pid);
            changed = true;
        }
    }
    if changed {
        let _ = save_records(&all);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn platforms() {
        assert_eq!(platform("macos", "aarch64").as_deref(), Some("osx-arm64"));
        assert_eq!(platform("linux", "arm").as_deref(), Some("linux-arm"));
        assert_eq!(platform("windows", "x86_64").as_deref(), Some("win-x64"));
        assert_eq!(platform("windows", "arm"), None);
        assert_eq!(platform("freebsd", "x86_64"), None);
    }

    #[test]
    fn default_names() {
        assert_eq!(default_name("Nirs-MacBook-Pro.local"), "Nirs-MacBook-Pro");
        assert_eq!(default_name("my box"), "my-box");
        assert_eq!(default_name("--x"), "x");
        assert_eq!(default_name(""), "pitwall-host");
    }

    #[test]
    fn requests_like_the_page() {
        let (r, e) = check_request(
            &json!({ "repos": "acme/app, https://github.com/acme/api" }),
            "mini.local",
        );
        assert!(e.is_empty(), "{e:?}");
        assert_eq!(r.labels, vec!["pitwall-local"]);
        assert_eq!(r.watch, r.repos);
        let names: Vec<String> = instances(&r).into_iter().map(|i| i.name).collect();
        assert_eq!(names, vec!["mini-app", "mini-api"]);

        let (r, e) = check_request(
            &json!({ "scope": "org", "org": "acme", "group": "Build boxes", "watch": ["acme/app"], "labels": "mac, fast", "name": "mini" }),
            "h",
        );
        assert!(e.is_empty());
        let inst = &instances(&r)[0];
        assert_eq!(inst.url, "https://github.com/acme");
        let args = config_args(inst, &r, "TOKEN");
        assert_eq!(
            args[..5],
            [
                "--unattended",
                "--url",
                "https://github.com/acme",
                "--token",
                "TOKEN"
            ]
        );
        assert_eq!(args[args.len() - 2..], ["--runnergroup", "Build boxes"]);
        assert!(args.contains(&"mac,fast".to_string()));
    }

    #[test]
    fn two_repos_one_runner_name_is_refused() {
        let (_, e) = check_request(
            &json!({ "repos": "acme/app, other/app", "name": "box" }),
            "h",
        );
        assert!(
            e.get("name").is_some_and(|m| m.contains("same name")),
            "{e:?}"
        );
        let (_, e) = check_request(
            &json!({ "repos": "acme/app, acme/api", "name": "x".repeat(64) }),
            "h",
        );
        assert!(
            e.get("name").is_some_and(|m| m.contains("same name")),
            "{e:?}"
        );
    }

    #[test]
    fn anything_that_could_reach_a_command_line_is_refused() {
        for (input, field) in [
            (json!({ "repos": "" }), "repos"),
            (json!({ "repos": "acme/app;rm -rf ~" }), "repos"),
            (json!({ "repos": "a/1,a/2,a/3,a/4,a/5,a/6" }), "repos"),
            (json!({ "repos": "acme/app", "labels": "a b" }), "labels"),
            (
                json!({ "repos": "acme/app", "labels": "self-hosted" }),
                "labels",
            ),
            (json!({ "repos": "acme/app", "labels": "-x" }), "labels"),
            (json!({ "repos": "acme/app", "name": "$(id)" }), "name"),
            (
                json!({ "scope": "org", "org": "-acme", "watch": "acme/app" }),
                "org",
            ),
            (
                json!({ "scope": "org", "org": "acme", "watch": "" }),
                "watch",
            ),
            (
                json!({ "scope": "org", "org": "acme", "watch": "acme/app", "group": "x;y" }),
                "group",
            ),
        ] {
            assert!(
                check_request(&input, "h").1.contains_key(field),
                "{input} -> {field}"
            );
        }
    }

    #[test]
    fn public_repos_are_named_as_a_risk() {
        let seen = |full: &str, private| RepoSeen {
            full: full.into(),
            private,
        };
        assert!(exposure(&[seen("acme/app", Some(true))], None).is_empty());
        let r = exposure(&[seen("acme/app", Some(false)), seen("acme/x", None)], None);
        assert!(r[0].starts_with("acme/app is public: anyone can open a pull request"));
        assert!(r[1].starts_with("Couldn't tell whether acme/x"));
        assert!(exposure(&[], Some(&Ok(("Default".into(), true))))[0]
            .contains("Default runner group lets public repos"));
        assert!(exposure(&[], Some(&Ok(("Default".into(), false)))).is_empty());
        assert!(exposure(&[], Some(&Err("403".into())))[0]
            .contains("Couldn't read the organization's runner groups"));
        let groups = json!({ "runner_groups": [
            { "name": "Default", "default": true, "allows_public_repositories": true },
            { "name": "Private boxes", "default": false, "allows_public_repositories": false },
        ]});
        assert_eq!(pick_group(&groups, ""), Ok(("Default".into(), true)));
        assert_eq!(
            pick_group(&groups, "private boxes"),
            Ok(("Private boxes".into(), false))
        );
        assert!(pick_group(&groups, "Nope").is_err());
    }

    fn release(sha: &str, body: &str) -> Value {
        json!({
            "tag_name": "v2.330.0",
            "body": body,
            "assets": [{
                "name": "actions-runner-linux-x64-2.330.0.tar.gz",
                "browser_download_url": "https://github.com/actions/runner/releases/download/v2.330.0/actions-runner-linux-x64-2.330.0.tar.gz",
                "digest": format!("sha256:{sha}"),
            }]
        })
    }

    #[test]
    fn the_download_needs_a_checksum_that_agrees() {
        let a = "a".repeat(64);
        let noted = format!("<!-- BEGIN SHA linux-x64 -->{a}<!-- END SHA linux-x64 -->");
        let got = pick_asset(&release(&a, &noted), "linux-x64").unwrap();
        assert_eq!(got.sha256, a);
        assert_eq!(got.version, "2.330.0");
        assert!(pick_asset(&release(&"c".repeat(64), &noted), "linux-x64")
            .unwrap_err()
            .contains("disagree"));
        assert!(pick_asset(&release("", ""), "linux-x64")
            .unwrap_err()
            .contains("no published checksum"));
        assert!(pick_asset(&release(&a, ""), "osx-arm64")
            .unwrap_err()
            .contains("no download for osx-arm64"));
        let mut elsewhere = release(&a, "");
        elsewhere["assets"][0]["browser_download_url"] = "https://evil.example/x.tar.gz".into();
        assert!(pick_asset(&elsewhere, "linux-x64")
            .unwrap_err()
            .contains("GitHub's own release page"));
    }

    #[test]
    fn records_and_targets() {
        let good = json!({ "name": "box", "url": "https://github.com/a/b", "dir": "/x", "label": "l", "service": "systemd" });
        let mut bad = good.clone();
        bad["name"] = "$(id)".into();
        let text = json!({ "runners": [good, bad] }).to_string();
        let got = parse_records(&text);
        assert_eq!(got.len(), 1);
        assert_eq!(parse_records("{nope"), vec![]);

        let mine = Target {
            id: "t1".into(),
            name: "Lab".into(),
            source: "ssh".into(),
            hosts: vec!["pi".into()],
            repos: vec![],
            group: String::new(),
            instance: false,
            host: String::new(),
            label: "pi".into(),
            slots_per_node: None,
            enabled: true,
        };
        let added = add_host_target(
            std::slice::from_ref(&mine),
            "pitwall-local",
            &["acme/app".into()],
            "t2",
        )
        .unwrap();
        assert_eq!(added[1].name, TARGET_NAME);
        assert!(added[1].is_github());
        let again = add_host_target(&added, "pitwall-local", &["acme/api".into()], "t3").unwrap();
        assert_eq!(again[1].repos, vec!["acme/app", "acme/api"]);
        assert!(add_host_target(&again, "pitwall-local", &["acme/api".into()], "t4").is_none());
        let mut left = got[0].clone();
        left.label = "pitwall-local".into();
        assert!(drop_host_target(&again, "pitwall-local", &[left]).is_none());
        assert_eq!(
            drop_host_target(&again, "pitwall-local", &[])
                .unwrap()
                .len(),
            1
        );
        assert!(new_target_id().starts_with('t'));
    }

    #[test]
    fn vitals_on_each_os() {
        let stat = "cpu  100 0 100 700 100 0 0 0 0 0\ncpu0 50 0 50 350 50 0 0 0 0 0\ncpu1 50 0 50 350 50 0 0 0 0 0\nintr 1\n";
        let mem = "MemTotal:       8000000 kB\nMemFree:  100 kB\nMemAvailable:   6000000 kB\n";
        let v = parse_linux(stat, mem).unwrap();
        assert_eq!(v.cores, 2);
        assert_eq!(v.mem, 8_000_000 * 1024);
        assert_eq!(v.mem_used, 2_000_000 * 1024);
        assert_eq!(v.times, Some((200, 1000)));
        assert_eq!(busy_between(Some((200, 1000)), (500, 2000)), Some(0.3));
        assert_eq!(busy_between(None, (500, 2000)), None);
        assert_eq!(busy_between(Some((500, 2000)), (200, 1000)), None);

        let vm = "Mach Virtual Memory Statistics: (page size of 16384 bytes)\nPages free: 1000.\nPages active: 100000.\nPages wired down: 50000.\nPages occupied by compressor: 10000.\n";
        let v = parse_macos("8\n17179869184\n", "  12.5\n 50.0\n 0.0\n", vm).unwrap();
        assert_eq!(v.cores, 8);
        assert_eq!(v.mem_used, 160_000 * 16384);
        assert_eq!(v.busy, Some(62.5 / 800.0));

        let v = parse_windows("23\r\n16777216\r\n8388608\r\n12\r\n").unwrap();
        assert_eq!(v.cores, 12);
        assert_eq!(v.mem_used, 8_388_608 * 1024);
        assert_eq!(v.busy, Some(0.23));
        assert!(parse_windows("").is_none());
    }

    #[test]
    fn systemd_unit_runs_from_its_folder() {
        let u = systemd_unit("/home/me/.pitwall/runners/box", "box");
        assert!(u.contains("ExecStart=/home/me/.pitwall/runners/box/run.sh"));
        assert!(u.contains("Restart=always"));
        assert_eq!(unit_name("box"), "pitwall-runner-box.service");
    }
}
