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
pub const STEP: Duration = Duration::from_secs(10 * 60);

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

/// What to register: a runner for each repo, or one for an organization.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Request {
    pub scope: String,
    pub repos: Vec<String>,
    pub org: String,
    pub group: String,
    pub labels: Vec<String>,
    pub name: String,
    /// The repos whose jobs the dashboard shows for it.
    pub watch: Vec<String>,
    pub accept_public: bool,
}

/// Checks a request from the page or the CLI. Errors map a field to a message.
pub fn check_request(input: &Value, hostname: &str) -> (Request, BTreeMap<String, String>) {
    let mut errors = BTreeMap::new();
    let mut err = |k: &str, m: String| {
        errors.entry(k.to_string()).or_insert(m);
    };
    let scope = if input["scope"] == "org" {
        "org"
    } else {
        "repos"
    };
    let repos = if scope == "repos" {
        list(&input["repos"])
    } else {
        vec![]
    };
    let org = if scope == "org" {
        text(&input["org"])
    } else {
        String::new()
    };
    let group = if scope == "org" {
        text(&input["group"])
    } else {
        String::new()
    };
    let mut labels = list(&input["labels"]);
    if labels.is_empty() {
        labels = vec![DEFAULT_LABEL.into()];
    }
    let name = match text(&input["name"]) {
        n if n.is_empty() => default_name(hostname),
        n => n,
    };
    let watch = if scope == "repos" {
        repos.clone()
    } else {
        list(&input["watch"])
    };
    let use_repo = "Use owner/name, like octo-org/app, separated by commas.";
    if scope == "repos" {
        if repos.is_empty() {
            err("repos", "Add at least one repo, like octo-org/app.".into());
        } else if repos.len() > MAX_REPOS {
            err(
                "repos",
                format!("Up to {MAX_REPOS} repos: each one gets its own runner."),
            );
        } else if !repos.iter().all(|r| valid_repo(r)) {
            err("repos", use_repo.into());
        }
    } else {
        if !valid_org(&org) {
            err(
                "org",
                "The organization's name on GitHub, like octo-org.".into(),
            );
        }
        if !group.is_empty() && !valid_group(&group) {
            err(
                "group",
                "A runner group's name, or leave empty for the default group.".into(),
            );
        }
        if watch.is_empty() {
            err(
                "watch",
                "Name the repos whose jobs to show, like octo-org/app.".into(),
            );
        } else if watch.len() > 50 {
            err("watch", "Up to 50 repos.".into());
        } else if !watch.iter().all(|r| valid_repo(r)) {
            err("watch", use_repo.into());
        }
    }
    if labels.len() > MAX_LABELS || !labels.iter().all(|l| valid_label(l)) {
        err(
            "labels",
            format!("Up to {MAX_LABELS} labels of letters, digits, '.', '_' and '-', like {DEFAULT_LABEL}."),
        );
    } else if labels.iter().any(|l| l.eq_ignore_ascii_case("self-hosted")) {
        err(
            "labels",
            "Every runner has the self-hosted label already: add one only this machine has.".into(),
        );
    }
    let several = repos.len() > 1;
    let names: Vec<String> = if several {
        repos.iter().map(|r| instance_name(&name, r, true)).collect()
    } else {
        vec![name.clone()]
    };
    let mut unique = names.clone();
    unique.sort();
    unique.dedup();
    if !valid_name(&name)
        || (several
            && !repos
                .iter()
                .all(|r| valid_name(&instance_name(&name, r, true))))
    {
        err(
            "name",
            "Letters, digits, '.', '_' and '-', up to 64 characters.".into(),
        );
    } else if unique.len() != names.len() {
        err(
            "name",
            "Two repos would make runners with the same name: shorten the name, or register them one at a time."
                .into(),
        );
    }
    let request = Request {
        scope: scope.into(),
        repos,
        org,
        group,
        labels,
        name,
        watch,
        accept_public: input["acceptPublic"] == true,
    };
    (request, errors)
}

fn instance_name(base: &str, repo: &str, several: bool) -> String {
    if !several {
        return base.into();
    }
    let short = repo.split('/').nth(1).unwrap_or(repo);
    format!("{base}-{short}").chars().take(64).collect()
}

/// One runner a request makes.
#[derive(Clone, Debug, PartialEq)]
pub struct Instance {
    pub name: String,
    /// What config.sh registers with.
    pub url: String,
    /// The API path its tokens come from.
    pub api: String,
    pub repo: Option<String>,
    pub org: Option<String>,
}

/// The runners a request makes: one per repo, or one for the organization.
pub fn instances(r: &Request) -> Vec<Instance> {
    if r.scope == "org" {
        return vec![Instance {
            name: r.name.clone(),
            url: format!("https://github.com/{}", r.org),
            api: format!("orgs/{}", r.org),
            repo: None,
            org: Some(r.org.clone()),
        }];
    }
    let several = r.repos.len() > 1;
    r.repos
        .iter()
        .map(|repo| Instance {
            name: instance_name(&r.name, repo, several),
            url: format!("https://github.com/{repo}"),
            api: format!("repos/{repo}"),
            repo: Some(repo.clone()),
            org: None,
        })
        .collect()
}

/// What GitHub said about a repo: public or not, or that it couldn't be read.
pub struct RepoSeen {
    pub full: String,
    pub private: Option<bool>,
}

/// An organization's runner group: its name and whether public repos may use it, or why not known.
pub type GroupSeen = Result<(String, bool), String>;

/// Why this runner could end up running code from strangers, in words; empty when nothing does.
pub fn exposure(repos: &[RepoSeen], group: Option<&GroupSeen>) -> Vec<String> {
    let mut reasons = vec![];
    let is_are = |n: usize| if n > 1 { "are" } else { "is" };
    let open: Vec<&str> = repos
        .iter()
        .filter(|r| r.private == Some(false))
        .map(|r| r.full.as_str())
        .collect();
    let unknown: Vec<&str> = repos
        .iter()
        .filter(|r| r.private.is_none())
        .map(|r| r.full.as_str())
        .collect();
    if !open.is_empty() {
        reasons.push(format!(
            "{} {} public: anyone can open a pull request whose workflow runs on this machine.",
            open.join(", "),
            is_are(open.len())
        ));
    }
    if !unknown.is_empty() {
        reasons.push(format!(
            "Couldn't tell whether {} {} public.",
            unknown.join(", "),
            is_are(unknown.len())
        ));
    }
    match group {
        Some(Err(_)) => reasons.push(
            "Couldn't read the organization's runner groups, so public repos may use this runner."
                .into(),
        ),
        Some(Ok((name, true))) => reasons.push(format!(
            "The {name} runner group lets public repos use its runners, so a pull request from anyone can run on this machine."
        )),
        _ => {}
    }
    reasons
}

/// The runner group to check: the one named, else the organization's default.
pub fn pick_group(groups: &Value, name: &str) -> GroupSeen {
    let empty = vec![];
    let all = groups["runner_groups"].as_array().unwrap_or(&empty);
    let g = if name.is_empty() {
        all.iter().find(|g| g["default"] == true)
    } else {
        all.iter().find(|g| {
            g["name"]
                .as_str()
                .is_some_and(|n| n.eq_ignore_ascii_case(name))
        })
    };
    match g {
        Some(g) => Ok((
            g["name"].as_str().unwrap_or("").to_string(),
            g["allows_public_repositories"] == true,
        )),
        None if name.is_empty() => Err("No default runner group.".into()),
        None => Err(format!("No runner group called {name}.")),
    }
}

/// A runner download, with the SHA-256 GitHub publishes for it.
#[derive(Clone, Debug, PartialEq)]
pub struct Asset {
    pub version: String,
    pub name: String,
    pub url: String,
    pub sha256: String,
}

fn is_hex64(s: &str) -> bool {
    s.len() == 64 && s.chars().all(|c| c.is_ascii_hexdigit())
}

/// The download for this machine from an actions/runner release. GitHub states each asset's
/// digest, and the release notes list them too; where both are there they must agree, and a
/// download with neither is refused.
pub fn pick_asset(release: &Value, platform: &str) -> Result<Asset, String> {
    let tag = release["tag_name"].as_str().unwrap_or("");
    let version = tag.strip_prefix('v').unwrap_or(tag).to_string();
    let parts: Vec<&str> = version.split('.').collect();
    if parts.len() != 3
        || !parts
            .iter()
            .all(|p| !p.is_empty() && p.chars().all(|c| c.is_ascii_digit()))
    {
        return Err("GitHub didn't say which runner version is current.".into());
    }
    let ext = if platform.starts_with("win-") {
        "zip"
    } else {
        "tar.gz"
    };
    let name = format!("actions-runner-{platform}-{version}.{ext}");
    let empty = vec![];
    let asset = release["assets"]
        .as_array()
        .unwrap_or(&empty)
        .iter()
        .find(|a| a["name"] == name.as_str())
        .ok_or(format!(
            "The runner {version} has no download for {platform}."
        ))?;
    let url = asset["browser_download_url"]
        .as_str()
        .unwrap_or("")
        .to_string();
    if !url.starts_with(&format!(
        "https://github.com/{RUNNER_REPO}/releases/download/"
    )) {
        return Err("The runner's download isn't on GitHub's own release page.".into());
    }
    let digest = asset["digest"]
        .as_str()
        .and_then(|d| {
            d.strip_prefix("sha256:")
                .or_else(|| d.strip_prefix("SHA256:"))
        })
        .filter(|d| is_hex64(d))
        .map(|d| d.to_ascii_lowercase());
    let body = release["body"].as_str().unwrap_or("");
    let begin = format!("<!-- BEGIN SHA {platform} -->");
    let end = format!("<!-- END SHA {platform} -->");
    let noted = body
        .find(&begin)
        .map(|i| &body[i + begin.len()..])
        .and_then(|rest| rest.find(&end).map(|j| rest[..j].trim()))
        .filter(|d| is_hex64(d))
        .map(|d| d.to_ascii_lowercase());
    if let (Some(a), Some(b)) = (&digest, &noted) {
        if a != b {
            return Err("The runner's two published checksums disagree.".into());
        }
    }
    let sha256 = digest
        .or(noted)
        .ok_or("The runner's download has no published checksum.")?;
    Ok(Asset {
        version,
        name,
        url,
        sha256,
    })
}

/// config.sh's arguments. The token is one of them: never print these.
pub fn config_args(inst: &Instance, r: &Request, token: &str) -> Vec<String> {
    let mut a: Vec<String> = [
        "--unattended",
        "--url",
        &inst.url,
        "--token",
        token,
        "--name",
        &inst.name,
        "--labels",
        &r.labels.join(","),
        "--work",
        "_work",
        "--replace",
    ]
    .iter()
    .map(|s| s.to_string())
    .collect();
    if inst.org.is_some() && !r.group.is_empty() {
        a.push("--runnergroup".into());
        a.push(r.group.clone());
    }
    a
}

pub fn unit_name(name: &str) -> String {
    format!("pitwall-runner-{name}.service")
}

/// The systemd user unit for a runner on Linux: started with the session, restarted if it stops.
pub fn systemd_unit(dir: &str, name: &str) -> String {
    format!(
        "[Unit]
Description=GitHub Actions runner {name} (set up by Pitwall)
After=network-online.target

[Service]
ExecStart={dir}/run.sh
WorkingDirectory={dir}
KillMode=process
KillSignal=SIGTERM
TimeoutStopSec=5min
Restart=always
RestartSec=10

[Install]
WantedBy=default.target
"
    )
}

/// A runner Pitwall registered here (runners.json).
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct Record {
    pub name: String,
    pub url: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub repo: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub org: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub group: Option<String>,
    #[serde(default)]
    pub labels: Vec<String>,
    pub label: String,
    #[serde(default)]
    pub watch: Vec<String>,
    pub dir: String,
    #[serde(default)]
    pub platform: String,
    #[serde(default)]
    pub version: String,
    #[serde(default)]
    pub at: i64,
    /// launchd, systemd or process.
    pub service: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub pid: Option<u32>,
}

/// The runners in runners.json; anything malformed is left out.
pub fn parse_records(text: &str) -> Vec<Record> {
    let raw: Value = serde_json::from_str(text).unwrap_or(Value::Null);
    raw["runners"]
        .as_array()
        .map(|a| {
            a.iter()
                .filter_map(|r| serde_json::from_value::<Record>(r.clone()).ok())
                .filter(|r| {
                    valid_name(&r.name)
                        && valid_label(&r.label)
                        && matches!(r.service.as_str(), "launchd" | "systemd" | "process")
                })
                .collect()
        })
        .unwrap_or_default()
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

// ---- This machine's CPU and memory ----

/// One reading: cores, total and used memory in bytes, and either CPU busy now (0–1) or the
/// counters (busy, total) to take the difference of.
#[derive(Clone, Debug, PartialEq, Default)]
pub struct Vitals {
    pub cores: u32,
    pub mem: u64,
    pub mem_used: u64,
    pub busy: Option<f64>,
    pub times: Option<(u64, u64)>,
}

/// Linux: /proc/stat's first line and /proc/meminfo.
pub fn parse_linux(stat: &str, meminfo: &str) -> Option<Vitals> {
    let cpu = stat.lines().find(|l| l.starts_with("cpu "))?;
    let n: Vec<u64> = cpu
        .split_whitespace()
        .skip(1)
        .take(8)
        .filter_map(|x| x.parse().ok())
        .collect();
    if n.len() < 4 {
        return None;
    }
    let total: u64 = n.iter().sum();
    let idle = n[3] + n.get(4).copied().unwrap_or(0);
    let cores = stat
        .lines()
        .filter(|l| l.starts_with("cpu") && l.as_bytes().get(3).is_some_and(u8::is_ascii_digit))
        .count() as u32;
    let kb = |key: &str| {
        meminfo
            .lines()
            .find(|l| l.starts_with(key))
            .and_then(|l| l.split_whitespace().nth(1))
            .and_then(|x| x.parse::<u64>().ok())
            .map(|k| k * 1024)
    };
    let mem = kb("MemTotal:")?;
    let avail = kb("MemAvailable:").or_else(|| kb("MemFree:"))?;
    Some(Vitals {
        cores: cores.max(1),
        mem,
        mem_used: mem.saturating_sub(avail),
        busy: None,
        times: Some((total - idle, total)),
    })
}

/// macOS: `sysctl -n hw.ncpu hw.memsize`, the sum of `ps -A -o %cpu`, and `vm_stat`.
pub fn parse_macos(sysctl: &str, ps: &str, vm_stat: &str) -> Option<Vitals> {
    let mut it = sysctl.split_whitespace();
    let cores: u32 = it.next()?.parse().ok()?;
    let mem: u64 = it.next()?.parse().ok()?;
    let pct: f64 = ps
        .lines()
        .filter_map(|l| l.trim().parse::<f64>().ok())
        .sum();
    let page: u64 = vm_stat
        .lines()
        .next()
        .and_then(|l| l.split("page size of ").nth(1))
        .and_then(|r| r.split_whitespace().next())
        .and_then(|x| x.parse().ok())
        .unwrap_or(4096);
    let pages = |key: &str| {
        vm_stat
            .lines()
            .find(|l| l.starts_with(key))
            .and_then(|l| l.rsplit(':').next())
            .and_then(|x| x.trim().trim_end_matches('.').parse::<u64>().ok())
            .unwrap_or(0)
    };
    let used =
        (pages("Pages active") + pages("Pages wired down") + pages("Pages occupied by compressor"))
            * page;
    Some(Vitals {
        cores: cores.max(1),
        mem,
        mem_used: used.min(mem),
        busy: Some((pct / (cores.max(1) as f64 * 100.0)).clamp(0.0, 1.0)),
        times: None,
    })
}

/// Windows: four lines from PowerShell: CPU load %, total and free memory in KB, logical cores.
pub fn parse_windows(out: &str) -> Option<Vitals> {
    let n: Vec<f64> = out
        .lines()
        .filter_map(|l| l.trim().replace(',', ".").parse::<f64>().ok())
        .collect();
    if n.len() < 4 {
        return None;
    }
    let mem = (n[1] * 1024.0) as u64;
    Some(Vitals {
        cores: (n[3] as u32).max(1),
        mem,
        mem_used: mem.saturating_sub((n[2] * 1024.0) as u64),
        busy: Some((n[0] / 100.0).clamp(0.0, 1.0)),
        times: None,
    })
}

const WIN_VITALS: &str = "(Get-CimInstance Win32_Processor | Measure-Object -Property LoadPercentage -Average).Average; \
$o = Get-CimInstance Win32_OperatingSystem; $o.TotalVisibleMemorySize; $o.FreePhysicalMemory; \
(Get-CimInstance Win32_ComputerSystem).NumberOfLogicalProcessors";

fn read_vitals() -> Option<Vitals> {
    let out = |cmd: &mut Command| {
        cmd.stdin(Stdio::null())
            .output()
            .ok()
            .filter(|o| o.status.success())
            .map(|o| String::from_utf8_lossy(&o.stdout).into_owned())
    };
    match std::env::consts::OS {
        "linux" => parse_linux(
            &std::fs::read_to_string("/proc/stat").ok()?,
            &std::fs::read_to_string("/proc/meminfo").ok()?,
        ),
        "macos" => parse_macos(
            &out(quiet_command("/usr/sbin/sysctl").args(["-n", "hw.ncpu", "hw.memsize"]))?,
            &out(quiet_command("/bin/ps").args(["-A", "-o", "%cpu="]))?,
            &out(&mut quiet_command("/usr/bin/vm_stat"))?,
        ),
        "windows" => parse_windows(&out(quiet_command("powershell").args([
            "-NoProfile",
            "-NonInteractive",
            "-Command",
            WIN_VITALS,
        ]))?),
        _ => None,
    }
}

/// CPU busy between two counter readings, or None without an earlier one (or counters went back).
pub fn busy_between(prev: Option<(u64, u64)>, cur: (u64, u64)) -> Option<f64> {
    let (pb, pt) = prev?;
    let (cb, ct) = cur;
    if ct <= pt || cb < pb {
        return None;
    }
    Some(((cb - pb) as f64 / (ct - pt) as f64).clamp(0.0, 1.0))
}

// ---- Registering, running and removing ----

static BUSY: Mutex<Option<String>> = Mutex::new(None);
static LAST_CPU: Mutex<Option<(u64, u64)>> = Mutex::new(None);

/// Where the runners live: $PITWALL_RUNNERS, else ~/.pitwall/runners.
pub fn base_dir() -> PathBuf {
    if let Some(p) = std::env::var_os("PITWALL_RUNNERS").filter(|p| !p.is_empty()) {
        return PathBuf::from(p);
    }
    home().join(".pitwall").join("runners")
}

fn home() -> PathBuf {
    std::env::var_os(if cfg!(windows) { "USERPROFILE" } else { "HOME" })
        .filter(|p| !p.is_empty())
        .map(PathBuf::from)
        .unwrap_or_else(|| PathBuf::from("."))
}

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
pub fn unavailable() -> Option<String> {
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

pub fn records() -> Vec<Record> {
    std::fs::read_to_string(base_dir().join("runners.json"))
        .map(|t| parse_records(&t))
        .unwrap_or_default()
}

fn save_records(list: &[Record]) -> Result<(), String> {
    let base = base_dir();
    std::fs::create_dir_all(&base).map_err(|e| e.to_string())?;
    let file = base.join("runners.json");
    let tmp = base.join("runners.json.tmp");
    let text =
        serde_json::to_string_pretty(&json!({ "runners": list })).map_err(|e| e.to_string())?;
    std::fs::write(&tmp, text).map_err(|e| e.to_string())?;
    std::fs::rename(&tmp, &file).map_err(|e| e.to_string())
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

fn units_dir() -> PathBuf {
    std::env::var_os("XDG_CONFIG_HOME")
        .filter(|p| !p.is_empty())
        .map(PathBuf::from)
        .unwrap_or_else(|| home().join(".config"))
        .join("systemd")
        .join("user")
}

fn systemctl(args: &[&str]) -> Command {
    let mut c = quiet_command("systemctl");
    c.arg("--user").args(args);
    c
}

/// Starts run.sh (run.cmd) in the background, in its own process group, and returns its pid.
fn spawn_detached(dir: &Path) -> Result<u32, String> {
    let mut cmd = if cfg!(windows) {
        let mut c = Command::new("cmd.exe");
        c.args(["/d", "/s", "/c", "run.cmd"]);
        c
    } else {
        Command::new(dir.join("run.sh"))
    };
    cmd.current_dir(dir)
        .env_remove("RUNNER_ALLOW_RUNASROOT")
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null());
    #[cfg(unix)]
    {
        use std::os::unix::process::CommandExt;
        cmd.process_group(0);
    }
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NEW_PROCESS_GROUP: u32 = 0x0000_0200;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        cmd.creation_flags(CREATE_NEW_PROCESS_GROUP | CREATE_NO_WINDOW);
    }
    let mut child = cmd.spawn().map_err(|e| e.to_string())?;
    let pid = child.id();
    // Nobody else ever waits on this child. Without a waiter a finished runner stays a zombie,
    // and `kill -0` keeps calling it alive, so status says running and resume never restarts it.
    std::thread::spawn(move || {
        let _ = child.wait();
    });
    Ok(pid)
}

fn alive(pid: u32) -> bool {
    if cfg!(windows) {
        quiet_command("tasklist")
            .args(["/FI", &format!("PID eq {pid}"), "/NH"])
            .output()
            .is_ok_and(|o| String::from_utf8_lossy(&o.stdout).contains(&pid.to_string()))
    } else {
        quiet_command("kill")
            .args(["-0", &pid.to_string()])
            .stderr(Stdio::null())
            .status()
            .is_ok_and(|s| s.success())
    }
}

fn kill(pid: u32) {
    let _ = if cfg!(windows) {
        quiet_command("taskkill")
            .args(["/t", "/f", "/pid", &pid.to_string()])
            .output()
    } else {
        // The runner and the worker it starts are one process group (spawn_detached). The
        // shell's own kill takes "-<pid>" as that group everywhere; /usr/bin/kill may not.
        quiet_command("/bin/sh")
            .args(["-c", "kill -s TERM -- \"-$1\"", "sh", &pid.to_string()])
            .output()
    };
}

/// Runs the runner in the background: (service, pid).
fn start_service(
    name: &str,
    dir: &Path,
    say: &mut dyn FnMut(String),
) -> Result<(String, Option<u32>), String> {
    match std::env::consts::OS {
        "macos" => {
            ok(script(dir, "svc", &["install".into()]), "svc.sh install")?;
            ok(script(dir, "svc", &["start".into()]), "svc.sh start")?;
            say("Running as a launchd service: it starts again when you log in.".into());
            return Ok(("launchd".into(), None));
        }
        "linux" => {
            let unit = units_dir().join(unit_name(name));
            let tried = std::fs::create_dir_all(units_dir())
                .map_err(|e| e.to_string())
                .and_then(|_| {
                    std::fs::write(&unit, systemd_unit(&dir.to_string_lossy(), name))
                        .map_err(|e| e.to_string())
                })
                .and_then(|_| ok(systemctl(&["daemon-reload"]), "systemctl"))
                .and_then(|_| {
                    ok(
                        systemctl(&["enable", "--now", &unit_name(name)]),
                        "systemctl",
                    )
                });
            if tried.is_ok() {
                say(format!(
                    "Running as the systemd user service {}.",
                    unit_name(name)
                ));
                return Ok(("systemd".into(), None));
            }
            let _ = std::fs::remove_file(&unit);
            say("No systemd user session here, so Pitwall runs it and starts it again whenever Pitwall starts.".into());
        }
        _ => say(
            "Running in the background: Pitwall starts it again whenever Pitwall starts.".into(),
        ),
    }
    Ok(("process".into(), Some(spawn_detached(dir)?)))
}

fn stop_service(r: &Record, say: &mut dyn FnMut(String)) {
    let dir = Path::new(&r.dir);
    match r.service.as_str() {
        "launchd" => {
            let _ = run(script(dir, "svc", &["stop".into()]));
            if let Err(e) = ok(
                script(dir, "svc", &["uninstall".into()]),
                "svc.sh uninstall",
            ) {
                say(format!("Couldn't stop {}'s service cleanly ({e}).", r.name));
                return;
            }
        }
        "systemd" => {
            let _ = run(systemctl(&["disable", "--now", &unit_name(&r.name)]));
            let _ = std::fs::remove_file(units_dir().join(unit_name(&r.name)));
            let _ = run(systemctl(&["daemon-reload"]));
        }
        _ => {
            if let Some(pid) = r.pid.filter(|p| alive(*p)) {
                kill(pid);
            }
        }
    }
    say(format!("Stopped {}.", r.name));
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
            return Err(format!(
                "{first} Confirm that you accept this to go on."
            ));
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
        assert!(e.get("name").is_some_and(|m| m.contains("same name")), "{e:?}");
        let (_, e) = check_request(
            &json!({ "repos": "acme/app, acme/api", "name": "x".repeat(64) }),
            "h",
        );
        assert!(e.get("name").is_some_and(|m| m.contains("same name")), "{e:?}");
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
