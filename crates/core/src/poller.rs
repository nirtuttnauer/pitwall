//! The data layer for the terminal UI, ported from src/poller.js: each target's cluster
//! snapshot over SSH, and the recent jobs of the repos its runner scale sets serve, from
//! GitHub's API. The poller runs on its own thread and keeps a shared `State` current.

use crate::config::Config;
use crate::{gh, now_ms, ssh};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::{BTreeMap, HashMap, HashSet};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

// ---------- State ----------

#[derive(Serialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase")]
pub struct Usage {
    pub cpu_m: f64,
    pub mem: f64,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Node {
    pub name: String,
    /// Allocatable CPU (millicores) and memory (bytes).
    pub cpu_m: f64,
    pub mem: f64,
    pub ready: bool,
    pub control: bool,
    pub arch: Option<String>,
    pub schedulable: bool,
    pub usage: Option<Usage>,
    /// A plain runner's fixed bay count (one: a runner runs one job at a time).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub slots_fixed: Option<u32>,
    /// A self-hosted runner shown as a node, rather than a Kubernetes node.
    #[serde(default, skip_serializing_if = "is_false")]
    pub runner: bool,
}

fn is_false(b: &bool) -> bool {
    !*b
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Pod {
    pub name: String,
    pub namespace: String,
    pub repo: String,
    pub phase: String,
    pub node: Option<String>,
    pub started_at: Option<i64>,
    pub usage: Option<Usage>,
}

/// The SSH host's own health, from pi-snapshot.sh.
#[derive(Serialize, Deserialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct Vitals {
    pub hostname: String,
    pub load: f64,
    pub cpus: f64,
    pub temp_milli_c: Option<f64>,
    pub mem_total: f64,
    pub mem_available: f64,
    pub uptime: f64,
    pub throttled: Option<String>,
    pub k3s_restarts: Option<u64>,
}

#[derive(Serialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Repo {
    pub owner: String,
    pub name: String,
    pub url: String,
    pub target_ids: Vec<String>,
}

impl Repo {
    pub fn full(&self) -> String {
        format!("{}/{}", self.owner, self.name)
    }
}

/// What one repo's runner pod reserves (its scale set's template), for right-sizing on Insights.
#[derive(Serialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct RunnerRequest {
    /// owner/name
    pub repo: String,
    /// Millicores; None when the pod asks for none.
    pub cpu_m: Option<f64>,
    /// Bytes; None when the pod asks for none.
    pub mem: Option<f64>,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct TargetState {
    pub id: String,
    pub name: String,
    pub label: String,
    pub hosts: Vec<String>,
    pub slots_per_node: Option<u32>,
    pub ok: bool,
    pub error: Option<String>,
    pub checked_at: Option<i64>,
    /// When the snapshot in flight was asked for; None between polls.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub asked_at: Option<i64>,
    /// The host that answered last.
    pub host: Option<String>,
    pub nodes: Vec<Node>,
    pub pods: Vec<Pod>,
    pub vitals: Option<Vitals>,
    /// What one runner pod asks for, in millicores (0 when unknown).
    pub runner_cpu_m: f64,
    /// The same, per repo's scale set, memory too.
    pub runner_requests: Vec<RunnerRequest>,
    pub repos: Vec<Repo>,
}

#[derive(Serialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase")]
pub struct GithubState {
    pub ok: bool,
    pub error: Option<String>,
    /// Some repos failed but others loaded.
    pub warning: Option<String>,
    pub checked_at: Option<i64>,
    pub rate_remaining: Option<i64>,
    /// Waiting out GitHub's rate limit until then.
    pub paused_until: Option<i64>,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Step {
    pub name: String,
    pub status: String,
    pub conclusion: Option<String>,
    pub ms: Option<i64>,
}

#[derive(Serialize, Deserialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase")]
pub struct Job {
    pub id: u64,
    pub run_id: u64,
    pub name: String,
    pub workflow: String,
    pub title: String,
    pub pr: Option<u64>,
    pub branch: String,
    pub sha: Option<String>,
    pub attempt: u64,
    pub event: String,
    pub actor: Option<String>,
    /// A person, a bot or an AI agent (see authors.rs).
    pub author: crate::authors::Author,
    pub labels: Vec<String>,
    /// The label that matched a target, and that target.
    pub label: String,
    pub target_id: String,
    pub status: String,
    pub conclusion: Option<String>,
    pub created_at: Option<i64>,
    pub started_at: Option<i64>,
    pub completed_at: Option<i64>,
    pub runner: Option<String>,
    pub url: String,
    pub steps: Vec<Step>,
}

#[derive(Serialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase")]
pub struct State {
    /// One entry per enabled target, in config order.
    pub targets: Vec<TargetState>,
    pub github: GithubState,
    /// Union across targets, sorted by name.
    pub repos: Vec<Repo>,
    /// "owner/name" -> its recent jobs, newest first.
    pub jobs: BTreeMap<String, Vec<Job>>,
}

/// A finished job as stored in history.jsonl: what the run-time estimates and right-sizing need.
#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct HistoryRecord {
    pub id: u64,
    pub repo: String,
    /// The page's parser doesn't require it; an old record without one is still history.
    #[serde(default)]
    pub name: String,
    /// The branch it ran on; old records don't say.
    #[serde(default)]
    pub branch: Option<String>,
    #[serde(default)]
    pub result: Option<String>,
    #[serde(default)]
    pub started: Option<i64>,
    #[serde(default)]
    pub completed: Option<i64>,
    /// Each step's name and how long it took, for ghosts; old records have none.
    #[serde(default)]
    pub steps: Vec<(String, f64)>,
    /// The CPU and memory the runner pod peaked at while the job ran, sampled by the page's
    /// poller. Records from before that (or from a poller without metrics) have none.
    #[serde(default)]
    pub cpu_peak: Option<f64>,
    #[serde(default)]
    pub mem_peak: Option<f64>,
    /// The target it ran on; old records don't say.
    #[serde(default)]
    pub target: Option<String>,
}

/// Parse history.jsonl, skipping blank or damaged lines.
pub fn parse_history(text: &str) -> Vec<HistoryRecord> {
    text.lines()
        .filter(|l| !l.trim().is_empty())
        .filter_map(|l| serde_json::from_str(l).ok())
        .collect()
}

// ---------- Small parsers ----------

/// Kubernetes CPU quantity -> millicores.
pub fn cpu_m(q: &Value) -> Option<f64> {
    let s: std::borrow::Cow<'_, str> = match q {
        Value::String(s) => std::borrow::Cow::Borrowed(s.as_str()),
        Value::Number(n) => std::borrow::Cow::Owned(n.to_string()),
        _ => return None,
    };
    // The same arithmetic as src/poller.js: multiply by 1000, or divide by 1000/1e6.
    // (Multiplying by 1e-6 instead would round differently in the last bit.)
    let last = s.chars().last()?;
    let (num, suffix) = if matches!(last, 'n' | 'u' | 'm') {
        (&s[..s.len() - 1], last)
    } else {
        (&s[..], ' ')
    };
    let n = num.parse::<f64>().ok()?;
    Some(match suffix {
        'n' => n / 1e6,
        'u' => n / 1e3,
        'm' => n,
        _ => n * 1000.0,
    })
}

/// Kubernetes memory quantity -> bytes.
pub fn bytes(q: &Value) -> Option<f64> {
    let s: std::borrow::Cow<'_, str> = match q {
        Value::String(s) => std::borrow::Cow::Borrowed(s.as_str()),
        Value::Number(n) => std::borrow::Cow::Owned(n.to_string()),
        _ => return None,
    };
    let split = s
        .find(|c: char| !(c.is_ascii_digit() || c == '.'))
        .unwrap_or(s.len());
    let (num, unit) = s.split_at(split);
    let n: f64 = num.parse().ok()?;
    if unit.is_empty() {
        return Some(n);
    }
    let pow = match unit.chars().next()?.to_ascii_uppercase() {
        'K' => 1,
        'M' => 2,
        'G' => 3,
        'T' => 4,
        'E' => 5,
        _ => return None,
    };
    let base: f64 = match unit {
        // Kubernetes' binary suffixes are "Ki", "Mi"…: "1ki" is not one.
        u if u.len() == 2
            && u.ends_with('i')
            && u.starts_with(|c: char| c.is_ascii_uppercase()) =>
        {
            1024.0
        }
        u if u.len() == 1 => 1000.0,
        _ => return None,
    };
    Some(n * base.powi(pow))
}

/// "2026-12-07" or "2026-12-07T00:29:14Z" (fractional seconds or an offset too) -> ms since the epoch.
pub fn parse_time(s: &str) -> Option<i64> {
    let b = s.as_bytes();
    let num = |r: std::ops::Range<usize>| s.get(r)?.parse::<i64>().ok();
    // A bare date is midnight UTC, as Date.parse reads it (the page's parser).
    if b.len() == 10 && b[4] == b'-' && b[7] == b'-' {
        let (y, mo, d) = (num(0..4)?, num(5..7)?, num(8..10)?);
        if !(1..=12).contains(&mo) || !(1..=31).contains(&d) {
            return None;
        }
        return Some(days_from_civil(y, mo, d) * 86_400_000);
    }
    if b.len() < 20 || b[4] != b'-' || b[7] != b'-' || (b[10] != b'T' && b[10] != b' ') {
        return None;
    }
    let (y, mo, d) = (num(0..4)?, num(5..7)?, num(8..10)?);
    let (h, mi, sec) = (num(11..13)?, num(14..16)?, num(17..19)?);
    // Out-of-range fields are not a date (Date.parse refuses them too).
    if !(1..=12).contains(&mo) || !(1..=31).contains(&d) || h > 23 || mi > 59 || sec > 59 {
        return None;
    }
    let mut rest = &s[19..];
    let mut ms = 0;
    if let Some(frac) = rest.strip_prefix('.') {
        let fb = frac.as_bytes();
        let mut len = 0;
        let mut mul = 100;
        while len < fb.len() && fb[len].is_ascii_digit() {
            if mul > 0 {
                ms += i64::from(fb[len] - b'0') * mul;
                mul /= 10;
            }
            len += 1;
        }
        rest = &frac[len..];
    }
    let offset_min = match rest {
        "Z" | "z" | "" => 0,
        o if o.len() == 6 && (o.starts_with('+') || o.starts_with('-')) => {
            // Slice only after checking the bytes are the ASCII digits a boundary slice needs.
            let b = o.as_bytes();
            if !b[1..3].iter().all(u8::is_ascii_digit)
                || b[3] != b':'
                || !b[4..6].iter().all(u8::is_ascii_digit)
            {
                return None;
            }
            let v = o[1..3].parse::<i64>().ok()? * 60 + o[4..6].parse::<i64>().ok()?;
            if o.starts_with('-') {
                -v
            } else {
                v
            }
        }
        _ => return None,
    };
    let days = days_from_civil(y, mo, d);
    Some(((days * 86_400 + h * 3600 + mi * 60 + sec) - offset_min * 60) * 1000 + ms)
}

/// Days from the civil date (Howard Hinnant's algorithm).
fn days_from_civil(y: i64, mo: i64, d: i64) -> i64 {
    let y2 = if mo <= 2 { y - 1 } else { y };
    let era = y2.div_euclid(400);
    let yoe = y2 - era * 400;
    let mp = (mo + 9) % 12;
    let doy = (153 * mp + 2) / 5 + d - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    era * 146_097 + doe - 719_468
}

fn time_of(v: &Value) -> Option<i64> {
    v.as_str().and_then(parse_time)
}

fn str_of(v: &Value) -> String {
    v.as_str().unwrap_or_default().to_string()
}

/// "Run actions/checkout@3d3c…" -> "actions/checkout"
pub fn step_name(name: &str) -> String {
    if let Some(rest) = name.strip_prefix("Run ") {
        if !rest.contains(' ') {
            if let Some((action, version)) = rest.rsplit_once('@') {
                // Only a lowercase SHA or a vX.Y tag: a branch or an odd ref stays as written.
                let sha = version.len() >= 7
                    && version
                        .chars()
                        .all(|c| c.is_ascii_digit() || ('a'..='f').contains(&c));
                let tag = version.starts_with('v')
                    && version.len() > 1
                    && version[1..].chars().all(|c| c.is_ascii_digit() || c == '.');
                if sha || tag {
                    return action.to_string();
                }
            }
        }
    }
    name.to_string()
}

// ---------- Targets ----------

/// A snapshot from one target: the host that answered and the parsed JSON.
type SnapshotResult = Result<(String, Value), String>;

/// The slow-changing part of a full snapshot, reused by light ones.
struct Shape {
    ars: Value,
    nodes: Value,
    at: i64,
}

pub(crate) fn blank_target(t: &crate::config::Target, cached: Option<&Vec<Repo>>) -> TargetState {
    // Plain and GitLab runners: the repos come from the config, as there are no scale sets to
    // read them from.
    let configured = || {
        let base = t.gitlab_host().trim_end_matches('/');
        t.repos
            .iter()
            .map(|r| {
                // A GitHub repo is owner/name; a GitLab project may be group/subgroup/project.
                // The owner is every segment but the last, so full() stays the path GitLab knows.
                let (owner, name) = r.rsplit_once('/').unwrap_or(("", r.as_str()));
                Repo {
                    owner: owner.into(),
                    name: name.into(),
                    url: if t.is_gitlab() {
                        format!("{base}/{r}")
                    } else {
                        format!("https://github.com/{r}")
                    },
                    target_ids: vec![],
                }
            })
            .collect()
    };
    TargetState {
        id: t.id.clone(),
        name: t.name.clone(),
        label: t.label.clone(),
        hosts: if t.source == "ssh" {
            t.hosts.clone()
        } else {
            vec![]
        },
        slots_per_node: t.slots_per_node,
        ok: false,
        error: None,
        checked_at: None,
        asked_at: None,
        host: None,
        nodes: vec![],
        pods: vec![],
        vitals: None,
        runner_cpu_m: f64::NAN,
        runner_requests: vec![],
        repos: if t.is_github() || t.is_gitlab() {
            configured()
        } else {
            cached.cloned().unwrap_or_default()
        },
    }
}

/// Fill a target in from a snapshot (pi-snapshot.sh's JSON). Fails on a malformed one.
pub fn apply_snapshot(
    t: &mut TargetState,
    host: &str,
    data: &Value,
    now: i64,
) -> Result<(), String> {
    fn items(v: &Value) -> &[Value] {
        v.get("items")
            .and_then(Value::as_array)
            .map(Vec::as_slice)
            .unwrap_or(&[])
    }
    // The three lists a snapshot always has. A reply without them is not a snapshot: refuse it
    // rather than record a healthy, empty cluster over the last good one.
    fn required_items<'a>(data: &'a Value, key: &str) -> Result<&'a [Value], String> {
        data[key]
            .get("items")
            .and_then(Value::as_array)
            .map(Vec::as_slice)
            .ok_or_else(|| format!("not a pi-snapshot.sh snapshot: {key}.items is missing"))
    }
    let ars = required_items(data, "ars")?;
    let repo_of = |s: &Value| -> Option<Repo> {
        let url = s["spec"]["githubConfigUrl"].as_str()?;
        let path = url.split("://").nth(1).unwrap_or(url);
        let mut parts = path.split('/').skip(1).filter(|p| !p.is_empty());
        Some(Repo {
            owner: parts.next()?.to_string(),
            name: parts.next()?.to_string(),
            url: url.to_string(),
            target_ids: vec![],
        })
    };
    let mut repos: Vec<Repo> = ars.iter().filter_map(repo_of).collect();
    repos.sort_by_key(|r| r.name.to_lowercase());
    repos.dedup_by(|a, b| a.owner == b.owner && a.name == b.name);
    let ns_to_repo: HashMap<String, String> = ars
        .iter()
        .filter_map(|s| Some((str_of(&s["metadata"]["namespace"]), repo_of(s)?.name)))
        .collect();
    // What one runner pod reserves: pod-level resources, else the sum of its containers.
    let request = |spec: &Value, key: &str, parse: fn(&Value) -> Option<f64>| -> Option<f64> {
        parse(&spec["resources"]["requests"][key]).or_else(|| {
            let mut sum = 0.0;
            let mut any = false;
            if let Some(cs) = spec["containers"].as_array() {
                for c in cs {
                    if let Some(v) = parse(&c["resources"]["requests"][key]) {
                        sum += v;
                        any = true;
                    }
                }
            }
            any.then_some(sum)
        })
    };
    let runner_requests: Vec<RunnerRequest> = ars
        .iter()
        .filter_map(|s| {
            let r = repo_of(s)?;
            let spec = &s["spec"]["template"]["spec"];
            Some(RunnerRequest {
                repo: r.full(),
                cpu_m: request(spec, "cpu", cpu_m),
                mem: request(spec, "memory", bytes),
            })
        })
        .collect();
    let runner_cpu_m = runner_requests
        .iter()
        .filter_map(|r| r.cpu_m)
        .fold(0.0, f64::max);
    let node_use: HashMap<String, Usage> = items(&data["nodeMetrics"])
        .iter()
        .map(|m| {
            let u = Usage {
                cpu_m: cpu_m(&m["usage"]["cpu"]).unwrap_or(f64::NAN),
                mem: bytes(&m["usage"]["memory"]).unwrap_or(f64::NAN),
            };
            (str_of(&m["metadata"]["name"]), u)
        })
        .collect();
    let mut nodes: Vec<Node> = required_items(data, "nodes")?
        .iter()
        .map(|n| {
            let name = str_of(&n["metadata"]["name"]);
            let labels = n["metadata"]["labels"].as_object();
            Node {
                cpu_m: cpu_m(&n["status"]["allocatable"]["cpu"]).unwrap_or(f64::NAN),
                mem: bytes(&n["status"]["allocatable"]["memory"]).unwrap_or(f64::NAN),
                ready: n["status"]["conditions"].as_array().is_some_and(|cs| {
                    cs.iter()
                        .any(|c| c["type"] == "Ready" && c["status"] == "True")
                }),
                control: labels.is_some_and(|l| {
                    l.keys().any(|k| {
                        k == "node-role.kubernetes.io/control-plane"
                            || k == "node-role.kubernetes.io/master"
                    })
                }),
                arch: labels
                    .and_then(|l| l.get("kubernetes.io/arch"))
                    .and_then(Value::as_str)
                    .map(String::from),
                schedulable: !n["spec"]["unschedulable"].as_bool().unwrap_or(false),
                usage: node_use.get(&name).cloned(),
                slots_fixed: None,
                runner: false,
                name,
            }
        })
        .collect();
    nodes.sort_by(|a, b| b.control.cmp(&a.control).then_with(|| a.name.cmp(&b.name)));
    let pod_use: HashMap<String, Usage> = items(&data["podMetrics"])
        .iter()
        .map(|m| {
            let cs = m["containers"].as_array().map(Vec::as_slice).unwrap_or(&[]);
            let u = Usage {
                cpu_m: cs.iter().filter_map(|c| cpu_m(&c["usage"]["cpu"])).sum(),
                mem: cs.iter().filter_map(|c| bytes(&c["usage"]["memory"])).sum(),
            };
            (str_of(&m["metadata"]["name"]), u)
        })
        .collect();
    let pods = required_items(data, "pods")?
        .iter()
        .filter_map(|p| {
            let namespace = str_of(&p["metadata"]["namespace"]);
            let repo = ns_to_repo.get(&namespace)?.clone();
            let name = str_of(&p["metadata"]["name"]);
            Some(Pod {
                usage: pod_use.get(&name).cloned(),
                name,
                namespace,
                repo,
                phase: str_of(&p["status"]["phase"]),
                node: p["spec"]["nodeName"]
                    .as_str()
                    .filter(|s| !s.is_empty())
                    .map(String::from),
                started_at: time_of(&p["status"]["startTime"])
                    .or_else(|| time_of(&p["metadata"]["creationTimestamp"])),
            })
        })
        .collect();
    let vitals = serde_json::from_value::<Vitals>(data["vitals"].clone())
        .ok()
        .filter(|_| data["vitals"].is_object());
    t.ok = true;
    t.error = None;
    t.checked_at = Some(now);
    t.host = Some(host.to_string());
    t.nodes = nodes;
    t.pods = pods;
    t.vitals = vitals;
    t.runner_cpu_m = runner_cpu_m;
    t.runner_requests = runner_requests;
    t.repos = repos;
    Ok(())
}

// ---------- GitHub ----------

#[derive(Debug)]
enum GhError {
    RateLimited(i64),
    Other(String),
}

impl From<String> for GhError {
    fn from(s: String) -> Self {
        GhError::Other(s)
    }
}

/// GitHub's API. PITWALL_GITHUB_API points it elsewhere, for tests against a fake GitHub.
pub fn api_base() -> String {
    std::env::var("PITWALL_GITHUB_API")
        .ok()
        .filter(|v| !v.is_empty())
        .unwrap_or_else(|| "https://api.github.com".into())
        .trim_end_matches('/')
        .to_string()
}

/// Talks to api.github.com with conditional requests, which don't spend rate limit.
/// Shared by the threads that fetch runs' jobs in parallel, so its caches sit behind a lock.
struct GitHub {
    agent: ureq::Agent,
    base: String,
    inner: Mutex<GhCache>,
}

#[derive(Default)]
struct GhCache {
    token: Option<String>,
    etags: HashMap<String, (String, Value)>,
    asked: HashSet<String>,
    rate_remaining: Option<i64>,
    rate_reset: i64,
}

impl GitHub {
    fn new() -> Self {
        let tls = ureq::tls::TlsConfig::builder()
            .root_certs(ureq::tls::RootCerts::PlatformVerifier)
            .build();
        let agent = ureq::Agent::config_builder()
            .http_status_as_error(false)
            .timeout_global(Some(Duration::from_secs(20)))
            .tls_config(tls)
            .user_agent("pitwall")
            .build()
            .into();
        GitHub {
            agent,
            base: api_base(),
            inner: Mutex::new(GhCache::default()),
        }
    }

    /// For tests: this API base, with the token already known (so `gh` is never run).
    #[cfg(test)]
    fn at(base: &str, token: &str) -> Self {
        let mut gh = GitHub::new();
        gh.base = base.to_string();
        gh.lock().token = Some(token.to_string());
        gh
    }

    fn lock(&self) -> std::sync::MutexGuard<'_, GhCache> {
        self.inner.lock().unwrap_or_else(|e| e.into_inner())
    }

    fn get(&self, path: &str) -> Result<Value, GhError> {
        let cached_token = self.lock().token.clone();
        let token = match cached_token {
            Some(t) => t,
            None => {
                let t = gh::token()?;
                self.lock().token = Some(t.clone());
                t
            }
        };
        let url = format!("{}{path}", self.base);
        let cached_etag = {
            let mut c = self.lock();
            c.asked.insert(url.clone());
            c.etags.get(&url).map(|(e, _)| e.clone())
        };
        let mut req = self
            .agent
            .get(&url)
            .header("Authorization", &format!("Bearer {token}"))
            .header("Accept", "application/vnd.github+json")
            .header("X-GitHub-Api-Version", "2022-11-28");
        if let Some(etag) = &cached_etag {
            req = req.header("If-None-Match", etag);
        }
        let mut res = req.call().map_err(|e| format!("GitHub: {e}"))?;
        let header = |name: &str| {
            res.headers()
                .get(name)
                .and_then(|v| v.to_str().ok())
                .map(String::from)
        };
        let remaining = header("x-ratelimit-remaining");
        if let Some(r) = remaining.as_deref().and_then(|r| r.parse().ok()) {
            self.lock().rate_remaining = Some(r);
        }
        let reset = header("x-ratelimit-reset")
            .and_then(|r| r.parse::<i64>().ok())
            .unwrap_or(0)
            * 1000;
        if reset > 0 {
            self.lock().rate_reset = reset;
        }
        let retry_after = header("retry-after")
            .and_then(|r| r.parse::<i64>().ok())
            .unwrap_or(0);
        let etag = header("etag");
        let status = res.status().as_u16();
        if status == 304 {
            if let Some((_, body)) = self.lock().etags.get(&url) {
                return Ok(body.clone());
            }
        }
        if status == 401 {
            self.lock().token = None;
        }
        if (status == 403 || status == 429)
            && (remaining.as_deref() == Some("0") || retry_after > 0)
        {
            let now = now_ms();
            let until = if retry_after > 0 {
                now + retry_after * 1000
            } else if reset > now {
                reset
            } else {
                now + 60_000
            };
            return Err(GhError::RateLimited(until));
        }
        if !(200..300).contains(&status) {
            return Err(GhError::Other(format!("GitHub {status} on {path}")));
        }
        let body: Value = res
            .body_mut()
            .with_config()
            .limit(32 << 20)
            .read_json()
            .map_err(|e| format!("GitHub: {e}"))?;
        if let Some(etag) = etag {
            self.lock().etags.insert(url, (etag, body.clone()));
        }
        Ok(body)
    }
}

// ---------- GitLab ----------

/// At most this many projects' jobs are read from a group's list (one API page holds 100).
const MAX_GROUP_PROJECTS: usize = 50;

/// GitLab answers a list one page at a time (x-next-page names the next): read at most this
/// many pages (500 items), so a huge list stays bounded.
const MAX_GITLAB_PAGES: usize = 5;

/// What each online runner is executing is one API call per runner: ask at most this many,
/// so a big fleet stays bounded.
const MAX_ONLINE_RUNNERS: usize = 20;

/// The GitLab token, from GITLAB_TOKEN. Empty when unset: the target says so.
fn gitlab_token() -> String {
    std::env::var("GITLAB_TOKEN").unwrap_or_default()
}

/// GitLab's API for runners. The host is each target's own (gitlab.com unless the config says
/// otherwise), and PRIVATE-TOKEN is the only auth it needs.
struct GitLab {
    agent: ureq::Agent,
}

impl GitLab {
    fn new() -> Self {
        let tls = ureq::tls::TlsConfig::builder()
            .root_certs(ureq::tls::RootCerts::PlatformVerifier)
            .build();
        let agent = ureq::Agent::config_builder()
            .http_status_as_error(false)
            .timeout_global(Some(Duration::from_secs(20)))
            .tls_config(tls)
            .user_agent("pitwall")
            .build()
            .into();
        GitLab { agent }
    }

    /// A GET on GitLab's API with the target's token, and the page it says comes next
    /// (x-next-page; none on the last page). Read-only: nothing else is sent.
    fn get(&self, url: &str, project: &str, token: &str) -> Result<(Value, Option<u32>), String> {
        let mut res = self
            .agent
            .get(url)
            .header("PRIVATE-TOKEN", token)
            .call()
            .map_err(|e| format!("GitLab: {e}"))?;
        let status = res.status().as_u16();
        if status == 401 || status == 403 {
            return Err(format!("GitLab {status} on {project}: check GITLAB_TOKEN."));
        }
        if !(200..300).contains(&status) {
            return Err(format!("GitLab {status} on {project}"));
        }
        let next = res
            .headers()
            .get("x-next-page")
            .and_then(|v| v.to_str().ok())
            .and_then(|v| v.trim().parse::<u32>().ok())
            .filter(|n| *n > 0);
        let body = res
            .body_mut()
            .with_config()
            .limit(8 << 20)
            .read_json()
            .map_err(|e| format!("GitLab: {e}"))?;
        Ok((body, next))
    }

    /// A list endpoint's pages, concatenated into one array. The base URL already carries
    /// per_page=100, and each next page appends &page=N; at most MAX_GITLAB_PAGES pages are
    /// read. A failed page fails the whole list, the pages already read dropped, like a
    /// first-page failure.
    fn pages(&self, url: &str, project: &str, token: &str) -> Result<Value, String> {
        let mut out = Vec::new();
        let mut page: Option<u32> = None;
        for _ in 0..MAX_GITLAB_PAGES {
            let at = match page {
                Some(n) => format!("{url}&page={n}"),
                None => url.to_string(),
            };
            let (body, next) = self.get(&at, project, token)?;
            out.extend(body.as_array().into_iter().flatten().cloned());
            page = next;
            if page.is_none() {
                break;
            }
        }
        Ok(Value::Array(out))
    }

    /// A project's runners, as (id, node) pairs.
    fn runners(&self, host: &str, project: &str, token: &str) -> Result<Vec<(u64, Node)>, String> {
        let url = format!(
            "{}/api/v4/projects/{}/runners?per_page=100",
            host.trim_end_matches('/'),
            encode_project(project)
        );
        Ok(runners_from_gitlab(&self.pages(&url, project, token)?))
    }

    /// The instance's runners, as (id, node) pairs: every runner the token can see. Listing
    /// them instance-wide may need an admin token.
    fn instance_runners(&self, host: &str, token: &str) -> Result<Vec<(u64, Node)>, String> {
        let url = format!("{}/api/v4/runners?per_page=100", host.trim_end_matches('/'));
        Ok(runners_from_gitlab(&self.pages(&url, "instance", token)?))
    }

    /// A group's runners, as (id, node) pairs. Subgroups are part of the path, encoded like a
    /// project's.
    fn group_runners(
        &self,
        host: &str,
        group: &str,
        token: &str,
    ) -> Result<Vec<(u64, Node)>, String> {
        let url = format!(
            "{}/api/v4/groups/{}/runners?per_page=100",
            host.trim_end_matches('/'),
            encode_project(group)
        );
        Ok(runners_from_gitlab(&self.pages(
            &url,
            &format!("group {group}"),
            token,
        )?))
    }

    /// A project's jobs, newest first.
    fn jobs(&self, host: &str, project: &str, token: &str) -> Result<Vec<Job>, String> {
        let url = format!(
            "{}/api/v4/projects/{}/jobs?per_page=100",
            host.trim_end_matches('/'),
            encode_project(project)
        );
        Ok(jobs_from_gitlab(&self.pages(&url, project, token)?))
    }

    /// An online runner's running jobs, as (project key, job) pairs.
    fn runner_jobs(
        &self,
        host: &str,
        runner: u64,
        name: &str,
        token: &str,
    ) -> Result<Vec<(String, Job)>, String> {
        let url = format!(
            "{}/api/v4/runners/{}/jobs?status=running&per_page=100",
            host.trim_end_matches('/'),
            runner
        );
        Ok(runner_jobs_from_gitlab(
            &self.pages(&url, &format!("runner {runner}"), token)?,
            name,
        ))
    }

    /// A group's projects, newest activity first, at most MAX_GROUP_PROJECTS of them: its
    /// list's pages are read (bounded), then the projects are cut, so a huge group is bounded.
    fn group_projects(&self, host: &str, group: &str, token: &str) -> Result<Vec<String>, String> {
        let url = format!(
            "{}/api/v4/groups/{}/projects?per_page=100&include_subgroups=true&archived=false&order_by=last_activity_at&sort=desc&simple=true",
            host.trim_end_matches('/'),
            encode_project(group)
        );
        let body = self.pages(&url, &format!("group {group}"), token)?;
        Ok(body
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(|p| {
                let full = p["path_with_namespace"].as_str().unwrap_or_default().trim();
                if !full.is_empty() {
                    return Some(full.to_string());
                }
                let ns = p["namespace"]["full_path"]
                    .as_str()
                    .unwrap_or_default()
                    .trim();
                let name = p["path"].as_str().unwrap_or_default().trim();
                (!ns.is_empty() && !name.is_empty()).then(|| format!("{ns}/{name}"))
            })
            .take(MAX_GROUP_PROJECTS)
            .collect())
    }
}

/// group/project -> group%2Fproject, as a project's path in GitLab's API.
fn encode_project(s: &str) -> String {
    let mut out = String::new();
    for b in s.bytes() {
        match b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => {
                out.push(b as char)
            }
            _ => out.push_str(&format!("%{b:02X}")),
        }
    }
    out
}

/// GitLab's runners as (id, node) pairs: one bay each (a runner runs one job at a time), ready
/// when online. No usage: GitLab doesn't report the machine's CPU or memory. The id lets a
/// runner listed by both a group and a project count once.
fn runners_from_gitlab(body: &Value) -> Vec<(u64, Node)> {
    let mut seen = HashSet::new();
    let mut runners: Vec<(u64, Node)> = body
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|r| {
            let id = r["id"].as_u64()?;
            if !seen.insert(id) {
                return None;
            }
            let desc = r["description"].as_str().unwrap_or_default().trim();
            let node = Node {
                name: if desc.is_empty() {
                    format!("runner-{id}")
                } else {
                    desc.to_string()
                },
                cpu_m: f64::NAN,
                mem: f64::NAN,
                ready: r["online"].as_bool().unwrap_or(false)
                    || r["status"].as_str() == Some("online"),
                control: false,
                arch: None,
                schedulable: true,
                usage: None,
                slots_fixed: Some(1),
                runner: true,
            };
            Some((id, node))
        })
        .collect();
    runners.sort_by(|a, b| a.1.name.cmp(&b.1.name));
    runners
}

/// A merge request pipeline's ref (`refs/merge-requests/<n>/head` or `/merge`) -> n.
fn merge_request(ref_name: &str) -> Option<u64> {
    let rest = ref_name.strip_prefix("refs/merge-requests/")?;
    let (n, tail) = rest.split_once('/')?;
    if !matches!(tail, "head" | "merge") {
        return None;
    }
    n.parse().ok()
}

/// One GitLab job as the poller's Job. When the answer carries them, the commit fills the
/// title, sha and the author's message, and the user fills the actor and the author's login;
/// without them the title is the ref and the author comes from the ref alone.
fn map_gitlab_job(j: &Value) -> Job {
    let ref_name = j["ref"].as_str().unwrap_or_default();
    // GitLab doesn't always send a job's created_at: started_at minus the time it waited in
    // the queue is when it was created, and its pipeline's created_at is the last resort.
    let created_at = time_of(&j["created_at"])
        .or_else(|| {
            let started = time_of(&j["started_at"])? as f64;
            let queued = j["queued_duration"].as_f64()?;
            Some((started - queued * 1000.0) as i64)
        })
        .or_else(|| time_of(&j["pipeline"]["created_at"]));
    let pipeline_ref = j["pipeline"]["ref"].as_str().unwrap_or_default();
    let commit = &j["commit"];
    let user = &j["user"];
    let raw = j["status"].as_str().unwrap_or_default();
    let status = match raw {
        "running" => "in_progress",
        "pending" | "created" => "queued",
        "success" | "failed" | "canceled" | "skipped" => "completed",
        other => other,
    };
    let conclusion = match raw {
        "success" => Some("success"),
        "failed" => Some("failure"),
        "canceled" => Some("cancelled"),
        "skipped" => Some("skipped"),
        _ => None,
    };
    let runner = &j["runner"];
    let runner_name = runner["description"]
        .as_str()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(String::from)
        .or_else(|| runner["id"].as_u64().map(|id| format!("runner-{id}")));
    Job {
        id: j["id"].as_u64().unwrap_or_default(),
        run_id: j["pipeline"]["id"].as_u64().unwrap_or_default(),
        name: str_of(&j["name"]),
        workflow: str_of(&j["stage"]),
        title: commit["title"]
            .as_str()
            .map(String::from)
            .unwrap_or_else(|| ref_name.to_string()),
        pr: merge_request(ref_name),
        branch: if ref_name.is_empty() {
            pipeline_ref.to_string()
        } else {
            ref_name.to_string()
        },
        sha: commit["id"]
            .as_str()
            .or_else(|| j["pipeline"]["sha"].as_str())
            .map(String::from),
        attempt: 1,
        event: "push".into(),
        actor: user["username"].as_str().map(String::from),
        author: crate::authors::author_of(
            user["username"].as_str(),
            Some(if user["bot"].as_bool().unwrap_or(false) {
                "Bot"
            } else {
                "User"
            }),
            ref_name,
            commit["message"].as_str(),
        ),
        labels: j["tag_list"]
            .as_array()
            .map(|ls| {
                ls.iter()
                    .filter_map(|l| l.as_str().map(String::from))
                    .collect()
            })
            .unwrap_or_default(),
        label: String::new(),
        target_id: String::new(),
        status: status.to_string(),
        conclusion: conclusion.map(String::from),
        created_at,
        started_at: time_of(&j["started_at"]),
        completed_at: time_of(&j["finished_at"]),
        runner: runner_name,
        url: str_of(&j["web_url"]),
        steps: vec![],
    }
}

/// GitLab's jobs, once each, newest first.
fn jobs_from_gitlab(body: &Value) -> Vec<Job> {
    let mut seen = HashSet::new();
    let mut jobs: Vec<Job> = body
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|j| {
            let id = j["id"].as_u64()?;
            if seen.insert(id) {
                Some(map_gitlab_job(j))
            } else {
                None
            }
        })
        .collect();
    jobs.sort_by_key(|j| std::cmp::Reverse(j.created_at.unwrap_or(i64::MIN)));
    jobs
}

/// A runner's running jobs as (project key, job): each id once, newest first, with the
/// runner's own name and running status. The key is the job's project when GitLab names one,
/// so it groups with that project's jobs, and the runner when it doesn't.
fn runner_jobs_from_gitlab(body: &Value, runner: &str) -> Vec<(String, Job)> {
    let mut seen = HashSet::new();
    let mut jobs: Vec<(String, Job)> = body
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|raw| {
            let id = raw["id"].as_u64()?;
            if !seen.insert(id) {
                return None;
            }
            let key = raw["project"]["path_with_namespace"]
                .as_str()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(String::from)
                .unwrap_or_else(|| format!("runner/{runner}"));
            let mut j = map_gitlab_job(raw);
            j.runner = Some(runner.to_string());
            j.status = "in_progress".into(); // it is running now
            j.conclusion = None;
            Some((key, j))
        })
        .collect();
    jobs.sort_by_key(|(_, j)| std::cmp::Reverse(j.created_at.unwrap_or(i64::MIN)));
    jobs
}

/// How often to ask, and how much.
#[derive(Clone, Debug)]
pub struct Settings {
    pub runs_per_repo: u32,
    pub pi_every: Duration,
    pub full_every: Duration,
    pub gh_every: Duration,
    /// Stop asking GitHub when fewer requests than this are left this hour.
    pub rate_floor: i64,
}

impl Default for Settings {
    fn default() -> Self {
        Settings {
            runs_per_repo: 30,
            pi_every: Duration::from_secs(15),
            full_every: Duration::from_secs(300),
            gh_every: Duration::from_secs(15),
            rate_floor: 50,
        }
    }
}

struct CachedRun {
    done: bool,
    attempt: u64,
    jobs: Vec<Job>,
}

/// Polls targets and GitHub; `state` is what the screen reads.
pub struct Poller {
    pub state: Arc<Mutex<State>>,
    config: Config,
    settings: Settings,
    shapes: HashMap<String, Shape>,
    repo_cache: HashMap<String, Vec<Repo>>,
    github: GitHub,
    gitlab: GitLab,
    /// GitLab targets' jobs, "group/project" -> its jobs, merged into State::jobs by poll_github.
    gitlab_jobs: BTreeMap<String, Vec<Job>>,
    /// Target id -> the ids of the running jobs its runners reported, rebuilt each pass.
    gitlab_runner_ids: BTreeMap<String, HashSet<u64>>,
    /// GitLab groups' projects, target id -> the last good list in API order, kept when the call fails.
    gitlab_group_projects: BTreeMap<String, Vec<String>>,
    /// For tests: the GitLab token, so no test has to touch the environment.
    gitlab_token: Option<String>,
    job_cache: HashMap<u64, CachedRun>,
}

fn paused_message(until: i64) -> String {
    let mins = ((until - now_ms()) as f64 / 60_000.0).ceil().max(1.0);
    format!("GitHub's hourly request limit is nearly used up. Pitwall will try again in {mins}m.")
}

impl Poller {
    pub fn new(config: Config, settings: Settings) -> Self {
        Poller {
            state: Arc::new(Mutex::new(State::default())),
            config,
            settings,
            shapes: HashMap::new(),
            repo_cache: HashMap::new(),
            github: GitHub::new(),
            gitlab: GitLab::new(),
            gitlab_jobs: BTreeMap::new(),
            gitlab_runner_ids: BTreeMap::new(),
            gitlab_group_projects: BTreeMap::new(),
            gitlab_token: None,
            job_cache: HashMap::new(),
        }
    }

    /// For tests: a poller whose GitHub is a local server.
    #[cfg(test)]
    fn with_github(config: Config, settings: Settings, github: GitHub) -> Self {
        Poller {
            github,
            ..Poller::new(config, settings)
        }
    }

    fn sync_targets(&self, state: &mut State) {
        let enabled = self.config.targets.iter().filter(|t| t.enabled);
        state.targets = enabled
            .map(|t| {
                match state
                    .targets
                    .iter()
                    .find(|p| p.id == t.id && p.hosts == t.hosts && !t.is_github())
                {
                    Some(prev) => TargetState {
                        name: t.name.clone(),
                        label: t.label.clone(),
                        slots_per_node: t.slots_per_node,
                        ..prev.clone()
                    },
                    None => blank_target(t, self.repo_cache.get(&t.id)),
                }
            })
            .collect();
    }

    /// One snapshot from every target, in parallel.
    pub fn poll_targets(&mut self) {
        let now = now_ms();
        // Mark every ask in flight, as src/poller.js does with t.askedAt, so the screen can say
        // it is asking again; the asks below clear it once they land or fail.
        let mut targets = {
            let mut state = self.state.lock().unwrap();
            self.sync_targets(&mut state);
            for t in &mut state.targets {
                t.asked_at = Some(now);
            }
            state.targets.clone()
        };
        let full_every = self.settings.full_every.as_millis() as i64;
        // Plain runners read from GitHub have no cluster to reach. Their jobs still load (their
        // repos come from the config); the bays are drawn by the desktop app and browser version.
        let github: HashSet<String> = self
            .config
            .targets
            .iter()
            .filter(|t| t.is_github())
            .map(|t| t.id.clone())
            .collect();
        // GitLab targets are polled from GitLab instead of over SSH (their runners are nodes).
        let gitlab: HashSet<String> = self
            .config
            .targets
            .iter()
            .filter(|t| t.is_gitlab())
            .map(|t| t.id.clone())
            .collect();
        for t in targets.iter_mut().filter(|t| github.contains(&t.id)) {
            t.ok = false;
            t.error = Some(
                "Runners read from GitHub show their jobs here; their bays are in the desktop app and browser version."
                    .into(),
            );
            t.checked_at = Some(now_ms());
        }
        let results: Vec<(String, SnapshotResult)> = std::thread::scope(|s| {
            let handles: Vec<_> = targets
                .iter()
                .filter(|t| !github.contains(&t.id) && !gitlab.contains(&t.id))
                .map(|t| {
                    let full = self
                        .shapes
                        .get(&t.id)
                        .is_none_or(|sh| now - sh.at >= full_every);
                    let hosts = t.hosts.clone();
                    let id = t.id.clone();
                    s.spawn(move || {
                        let r = ssh::snapshot(&hosts, full).and_then(|(host, out)| {
                            serde_json::from_str::<Value>(&out)
                                .map(|v| (host, v))
                                .map_err(|e| format!("The snapshot wasn't valid JSON ({e})"))
                        });
                        (id, r)
                    })
                })
                .collect();
            handles
                .into_iter()
                .map(|h| h.join().expect("snapshot thread"))
                .collect()
        });
        for (id, result) in results {
            let Some(t) = targets.iter_mut().find(|t| t.id == id) else {
                continue;
            };
            let outcome = result.and_then(|(host, mut data)| {
                // A light snapshot leaves out the scale sets and nodes: fill them in from the last full one.
                if !data["ars"].is_null() && !data["nodes"].is_null() {
                    self.shapes.insert(
                        id.clone(),
                        Shape {
                            ars: data["ars"].clone(),
                            nodes: data["nodes"].clone(),
                            at: now_ms(),
                        },
                    );
                } else if let Some(sh) = self.shapes.get(&id) {
                    data["ars"] = sh.ars.clone();
                    data["nodes"] = sh.nodes.clone();
                }
                apply_snapshot(t, &host, &data, now_ms())
            });
            match outcome {
                Ok(()) => {
                    self.repo_cache.insert(id, t.repos.clone());
                }
                Err(e) => {
                    t.ok = false;
                    t.error = Some(e);
                    t.checked_at = Some(now_ms());
                }
            }
        }
        self.poll_gitlab(&mut targets);
        for t in &mut targets {
            t.asked_at = None;
        }
        let repos = union_repos(&targets);
        let mut state = self.state.lock().unwrap();
        state.targets = targets;
        state.repos = repos;
    }

    /// GitLab targets: the instance's, group's and projects' runners become nodes, one bay
    /// each, and the projects' jobs feed the queue and bays (kept in gitlab_jobs for
    /// poll_github to show).
    fn poll_gitlab(&mut self, targets: &mut [TargetState]) {
        let confs: Vec<crate::config::Target> = self
            .config
            .targets
            .iter()
            .filter(|t| t.is_gitlab() && t.enabled)
            .cloned()
            .collect();
        if confs.is_empty() {
            self.gitlab_jobs.clear();
            self.gitlab_group_projects.clear();
            return;
        }
        // The projects every GitLab target serves: a removed one's jobs don't linger.
        let gitlab_ids: HashSet<&str> = self
            .config
            .targets
            .iter()
            .filter(|t| t.is_gitlab())
            .map(|t| t.id.as_str())
            .collect();
        self.gitlab_group_projects
            .retain(|id, _| gitlab_ids.contains(id.as_str()));
        let mut served: HashSet<String> = self
            .config
            .targets
            .iter()
            .filter(|t| t.is_gitlab())
            .flat_map(|t| t.repos.iter().cloned())
            .collect();
        for projects in self.gitlab_group_projects.values() {
            served.extend(projects.iter().cloned());
        }
        self.gitlab_jobs.retain(|k, _| served.contains(k));
        let token = self.gitlab_token.clone().unwrap_or_else(gitlab_token);
        for conf in confs {
            let Some(t) = targets.iter_mut().find(|t| t.id == conf.id) else {
                continue;
            };
            let now = now_ms();
            if token.is_empty() {
                t.ok = false;
                t.error = Some("No GitLab token. Set GITLAB_TOKEN.".into());
                t.checked_at = Some(now);
                continue;
            }
            let mut failed: Vec<(String, String)> = vec![];
            // Runner id -> node: a runner the instance, a group and a project all list counts
            // once, and the first answer (the instance's) names it.
            let mut nodes: BTreeMap<u64, Node> = BTreeMap::new();
            let mut sources = t.repos.len();
            if conf.instance {
                sources += 1;
                match self.gitlab.instance_runners(conf.gitlab_host(), &token) {
                    Ok(ns) => {
                        for (id, n) in ns {
                            nodes.entry(id).or_insert(n);
                        }
                    }
                    Err(e) => failed.push(("instance".into(), e)),
                }
            }
            let group = conf.group.trim();
            if !group.is_empty() {
                sources += 1;
                match self.gitlab.group_runners(conf.gitlab_host(), group, &token) {
                    Ok(ns) => {
                        for (id, n) in ns {
                            nodes.entry(id).or_insert(n);
                        }
                    }
                    Err(e) => failed.push((format!("group {group}"), e)),
                }
            }
            for r in &t.repos {
                match self.gitlab.runners(conf.gitlab_host(), &r.full(), &token) {
                    Ok(ns) => {
                        for (id, n) in ns {
                            nodes.entry(id).or_insert(n);
                        }
                    }
                    Err(e) => failed.push((r.full(), e)),
                }
            }
            // The online runners, at most MAX_ONLINE_RUNNERS of them, by name for a stable pick.
            let mut online: Vec<(u64, String)> = nodes
                .iter()
                .filter(|(_, n)| n.ready)
                .map(|(id, n)| (*id, n.name.clone()))
                .collect();
            online.sort_by(|a, b| a.1.cmp(&b.1));
            online.truncate(MAX_ONLINE_RUNNERS);
            let mut nodes: Vec<Node> = nodes.into_values().collect();
            nodes.sort_by(|a, b| a.name.cmp(&b.name));
            t.checked_at = Some(now);
            if failed.len() == sources {
                t.ok = false;
                t.error = Some(
                    failed
                        .first()
                        .map(|f| f.1.clone())
                        .unwrap_or_else(|| "No GitLab runner source answered.".into()),
                );
                continue;
            }
            // Last pass's runner jobs are rebuilt below: take them out first, so one that
            // finished doesn't linger (a project's own copy of the same job comes back with
            // its list).
            if let Some(old) = self.gitlab_runner_ids.remove(&t.id) {
                for list in self.gitlab_jobs.values_mut() {
                    list.retain(|j| !old.contains(&j.id));
                }
                self.gitlab_jobs.retain(|_, list| !list.is_empty());
            }
            let mut runner_ids: HashSet<u64> = HashSet::new();
            // The group's projects, newest activity first: their jobs are read like a
            // repo's, at most MAX_GROUP_PROJECTS of them. A failure keeps the last good list.
            if !group.is_empty() {
                match self
                    .gitlab
                    .group_projects(conf.gitlab_host(), group, &token)
                {
                    Ok(ps) => {
                        self.gitlab_group_projects.insert(t.id.clone(), ps);
                    }
                    Err(e) => failed.push((format!("group {group}"), e)),
                }
            }
            // The projects' jobs, under their full names: the target's repos, then its
            // group's projects, each once. A failed project keeps its last good list, and
            // the others still update.
            let group_projects: Vec<String> = self
                .gitlab_group_projects
                .get(&t.id)
                .cloned()
                .unwrap_or_default();
            let mut projects: Vec<String> = t.repos.iter().map(Repo::full).collect();
            for full in group_projects {
                if !projects.contains(&full) {
                    projects.push(full);
                }
            }
            for full in &projects {
                match self.gitlab.jobs(conf.gitlab_host(), full, &token) {
                    Ok(js) => {
                        let js: Vec<Job> = js
                            .into_iter()
                            .map(|mut j| {
                                j.label = t.label.clone();
                                j.target_id = t.id.clone();
                                j
                            })
                            .collect();
                        if js.is_empty() {
                            self.gitlab_jobs.remove(full);
                        } else {
                            self.gitlab_jobs.insert(full.clone(), js);
                        }
                    }
                    Err(e) => {
                        failed.push((full.clone(), e));
                        if let Some(old) = self.gitlab_jobs.get(full).cloned() {
                            self.gitlab_jobs.insert(full.clone(), old);
                        }
                    }
                }
            }
            // What each online runner is executing, one call each: their jobs join the
            // projects', each id once (a project's copy comes first).
            let mut seen: HashSet<u64> =
                self.gitlab_jobs.values().flatten().map(|j| j.id).collect();
            for (id, name) in &online {
                match self
                    .gitlab
                    .runner_jobs(conf.gitlab_host(), *id, name, &token)
                {
                    Ok(list) => {
                        for (key, mut j) in list {
                            if !seen.insert(j.id) {
                                continue;
                            }
                            j.label = t.label.clone();
                            j.target_id = t.id.clone();
                            runner_ids.insert(j.id);
                            let list = self.gitlab_jobs.entry(key).or_default();
                            list.push(j);
                            list.sort_by_key(|j| {
                                std::cmp::Reverse(j.created_at.unwrap_or(i64::MIN))
                            });
                        }
                    }
                    Err(e) => failed.push((format!("runner {id}"), e)),
                }
            }
            self.gitlab_runner_ids.insert(t.id.clone(), runner_ids);
            t.ok = true;
            t.error = if failed.is_empty() {
                None
            } else {
                let mut seen = HashSet::new();
                let names: Vec<&str> = failed
                    .iter()
                    .map(|f| f.0.as_str())
                    .filter(|n| seen.insert(*n))
                    .collect();
                Some(format!(
                    "Couldn't refresh {} ({}). Showing the rest.",
                    names.join(", "),
                    failed[0].1
                ))
            };
            t.host = None;
            t.nodes = nodes;
            t.pods = vec![];
        }
    }

    /// Every job of a repo's recent runs, with its labels; filtered by target label by the caller.
    fn repo_jobs(&mut self, repo: &Repo, listed: &mut HashSet<u64>) -> Result<Vec<Job>, GhError> {
        let (owner, name) = (&repo.owner, &repo.name);
        let runs_val = self.github.get(&format!(
            "/repos/{owner}/{name}/actions/runs?per_page={}",
            self.settings.runs_per_repo
        ))?;
        let runs = runs_val["workflow_runs"]
            .as_array()
            .map(Vec::as_slice)
            .unwrap_or(&[]);
        // Pull requests by head branch: GitHub often leaves a run's own pull_requests list empty.
        let mut pr_by_branch: HashMap<String, u64> = HashMap::new();
        // By head commit too: a branch can have had several pull requests, a commit only one.
        let mut pr_by_sha: HashMap<String, u64> = HashMap::new();
        let full = format!("{owner}/{name}");
        match self.github.get(&format!(
            "/repos/{owner}/{name}/pulls?state=all&sort=updated&direction=desc&per_page=50"
        )) {
            Ok(pulls) => {
                for p in pulls.as_array().into_iter().flatten().rev() {
                    if p["head"]["repo"]["full_name"].as_str() == Some(full.as_str()) {
                        if let (Some(r), Some(n)) =
                            (p["head"]["ref"].as_str(), p["number"].as_u64())
                        {
                            pr_by_branch.insert(r.to_string(), n);
                        }
                        if let (Some(sha), Some(n)) =
                            (p["head"]["sha"].as_str(), p["number"].as_u64())
                        {
                            pr_by_sha.insert(sha.to_string(), n);
                        }
                    }
                }
            }
            Err(GhError::RateLimited(u)) => return Err(GhError::RateLimited(u)),
            Err(_) => {} // the runs are listed by branch instead
        }
        let mut out = Vec::new();
        let mut to_fetch = Vec::new();
        for r in runs {
            let run_id = r["id"].as_u64().unwrap_or_default();
            listed.insert(run_id);
            let attempt = r["run_attempt"].as_u64().unwrap_or(1);
            // Finished runs never change, unless re-run: that bumps run_attempt.
            match self.job_cache.get(&run_id) {
                Some(hit) if hit.done && r["status"] == "completed" && hit.attempt == attempt => {
                    out.extend(hit.jobs.iter().cloned())
                }
                _ => to_fetch.push(r),
            }
        }
        // The rest, four at a time, like the page does.
        let github = &self.github;
        for chunk in to_fetch.chunks(4) {
            let fetched: Vec<Result<Value, GhError>> = std::thread::scope(|s| {
                let handles: Vec<_> = chunk
                    .iter()
                    .map(|r| {
                        let path = format!(
                            "/repos/{owner}/{name}/actions/runs/{}/jobs?per_page=100",
                            r["id"].as_u64().unwrap_or_default()
                        );
                        s.spawn(move || github.get(&path))
                    })
                    .collect();
                handles
                    .into_iter()
                    .map(|h| {
                        h.join()
                            .unwrap_or_else(|_| Err(GhError::Other("jobs worker panicked".into())))
                    })
                    .collect()
            });
            for (r, jobs) in chunk.iter().zip(fetched) {
                let jobs = jobs?;
                let branch = str_of(&r["head_branch"]);
                let sha = r["head_sha"].as_str().unwrap_or_default();
                let mapped: Vec<Job> = jobs["jobs"]
                    .as_array()
                    .into_iter()
                    .flatten()
                    .map(|j| {
                        map_job(
                            j,
                            r,
                            pr_by_sha.get(sha).copied(),
                            pr_by_branch.get(&branch).copied(),
                        )
                    })
                    .collect();
                self.job_cache.insert(
                    r["id"].as_u64().unwrap_or_default(),
                    CachedRun {
                        done: r["status"] == "completed",
                        attempt: r["run_attempt"].as_u64().unwrap_or(1),
                        jobs: mapped.clone(),
                    },
                );
                out.extend(mapped);
            }
        }
        out.sort_by_key(|j| std::cmp::Reverse(j.created_at));
        Ok(out)
    }

    /// Recent jobs of every repo the targets serve.
    pub fn poll_github(&mut self) {
        let (repos, targets, paused) = {
            let s = self.state.lock().unwrap();
            (s.repos.clone(), s.targets.clone(), s.github.paused_until)
        };
        // GitLab targets' repos never go to GitHub's API. The union in state.repos stays whole
        // for display; a repo is polled here unless GitLab targets are all that serve it.
        let gitlab: HashSet<&str> = self
            .config
            .targets
            .iter()
            .filter(|t| t.is_gitlab())
            .map(|t| t.id.as_str())
            .collect();
        // Repos only GitLab serves: their jobs come from gitlab_jobs, not from GitHub.
        let all_repos: HashSet<String> = repos.iter().map(Repo::full).collect();
        let gitlab_repos: HashSet<String> = repos
            .iter()
            .filter(|r| r.target_ids.iter().all(|id| gitlab.contains(id.as_str())))
            .map(Repo::full)
            .collect();
        // A group's projects need not be in the union at all: theirs are GitLab's jobs too,
        // unless another target serves the same repo from GitHub, which keeps its own list.
        let gitlab_keys: HashSet<String> = self
            .gitlab_jobs
            .keys()
            .filter(|k| gitlab_repos.contains(*k) || !all_repos.contains(*k))
            .cloned()
            .collect();
        let repos: Vec<Repo> = repos
            .into_iter()
            .filter(|r| r.target_ids.iter().any(|id| !gitlab.contains(id.as_str())))
            .collect();
        if repos.is_empty() {
            // No GitHub-served targets: drop their old jobs but keep GitLab's.
            let mut state = self.state.lock().unwrap();
            state.jobs = self
                .gitlab_jobs
                .iter()
                .filter(|(k, _)| gitlab_keys.contains(*k))
                .map(|(k, v)| (k.clone(), v.clone()))
                .collect();
            return;
        }
        if paused.is_some_and(|p| now_ms() < p) {
            // Still rate limited: GitHub keeps its last list, and GitLab (another API) updates.
            let mut state = self.state.lock().unwrap();
            for (k, v) in &self.gitlab_jobs {
                if gitlab_keys.contains(k) {
                    state.jobs.insert(k.clone(), v.clone());
                }
            }
            return;
        }
        // Each repo stands alone: one that fails keeps its last good jobs and is named in a warning.
        let mut failed: Vec<(String, String)> = vec![];
        let mut limited: Option<i64> = None;
        let mut listed = HashSet::new();
        self.github.lock().asked.clear();
        let mut jobs = BTreeMap::new();
        let mut keep_old: Vec<String> = vec![];
        for r in &repos {
            let key = r.full();
            if limited.is_some() {
                keep_old.push(key);
                continue;
            }
            let label_to_target: HashMap<&str, &str> = targets
                .iter()
                .filter(|t| r.target_ids.contains(&t.id))
                .map(|t| (t.label.as_str(), t.id.as_str()))
                .collect();
            match self.repo_jobs(r, &mut listed) {
                Ok(all) => {
                    let mine = all
                        .into_iter()
                        .filter_map(|mut j| {
                            let label = j
                                .labels
                                .iter()
                                .find(|l| label_to_target.contains_key(l.as_str()))?
                                .clone();
                            j.target_id = label_to_target[label.as_str()].to_string();
                            j.label = label;
                            Some(j)
                        })
                        .collect();
                    jobs.insert(key, mine);
                }
                Err(e) => {
                    match e {
                        GhError::RateLimited(u) => limited = Some(u),
                        GhError::Other(m) => failed.push((r.name.clone(), m)),
                    }
                    keep_old.push(key);
                }
            }
        }
        // A clean pass saw everything still in use: forget runs GitHub no longer lists and URLs no longer asked for.
        if limited.is_none() && failed.is_empty() {
            self.job_cache.retain(|id, _| listed.contains(id));
            let mut c = self.github.lock();
            let asked = std::mem::take(&mut c.asked);
            c.etags.retain(|url, _| asked.contains(url));
        }
        // GitLab's own jobs, beside GitHub's: a repo served by both keeps GitHub's list.
        for (key, list) in &self.gitlab_jobs {
            if gitlab_keys.contains(key) {
                jobs.entry(key.clone()).or_insert_with(|| list.clone());
            }
        }
        let mut state = self.state.lock().unwrap();
        for key in keep_old {
            let prev = state.jobs.remove(&key).unwrap_or_default();
            jobs.insert(key, prev);
        }
        state.jobs = jobs;
        let g = &mut state.github;
        g.checked_at = Some(now_ms());
        let (rate_remaining, rate_reset) = {
            let c = self.github.lock();
            (c.rate_remaining, c.rate_reset)
        };
        g.rate_remaining = rate_remaining;
        g.paused_until = limited;
        (g.ok, g.error, g.warning) = if let Some(until) = limited {
            (false, Some(paused_message(until)), None)
        } else if failed.len() == repos.len() {
            (false, Some(failed[0].1.clone()), None)
        } else if !failed.is_empty() {
            let names: Vec<_> = failed.iter().map(|f| f.0.as_str()).collect();
            let them = if failed.len() > 1 { "them" } else { "it" };
            let warning = format!(
                "Couldn't refresh {} ({}). Showing the last data for {them}.",
                names.join(", "),
                failed[0].1
            );
            (true, None, Some(warning))
        } else {
            (true, None, None)
        };
        // Nearly out of allowance: stop early and leave the rest for the user's own `gh` use.
        if limited.is_none()
            && g.rate_remaining
                .is_some_and(|r| r < self.settings.rate_floor)
            && rate_reset > now_ms()
        {
            g.paused_until = Some(rate_reset);
            g.warning = Some(paused_message(rate_reset));
        }
    }

    /// How long to wait before the next snapshot: twice as long when nothing is happening
    /// or a host is overloaded, since each snapshot is a handful of kubectl processes.
    fn pi_interval(&self) -> Duration {
        let s = self.state.lock().unwrap();
        let active = s.targets.iter().any(|t| !t.pods.is_empty())
            || s.jobs.values().flatten().any(|j| j.status != "completed");
        let strained = s.targets.iter().any(|t| {
            t.vitals
                .as_ref()
                .is_some_and(|v| v.cpus > 0.0 && v.load / v.cpus > 2.0)
        });
        if active && !strained {
            self.settings.pi_every
        } else {
            self.settings.pi_every * 2
        }
    }

    /// Poll forever on a background thread. Set `refresh` to ask again right away.
    pub fn spawn(mut self, refresh: Arc<AtomicBool>) -> Arc<Mutex<State>> {
        let state = self.state.clone();
        std::thread::spawn(move || {
            let (mut next_pi, mut next_gh) = (std::time::Instant::now(), std::time::Instant::now());
            loop {
                let now = std::time::Instant::now();
                let forced = refresh.swap(false, Ordering::Relaxed);
                if forced || now >= next_pi {
                    self.poll_targets();
                    next_pi = std::time::Instant::now() + self.pi_interval();
                }
                if forced || now >= next_gh {
                    if forced {
                        self.state.lock().unwrap().github.paused_until = None;
                    }
                    self.poll_github();
                    next_gh = std::time::Instant::now() + self.settings.gh_every;
                }
                std::thread::sleep(Duration::from_millis(200));
            }
        });
        state
    }
}

fn union_repos(targets: &[TargetState]) -> Vec<Repo> {
    let mut by_key: BTreeMap<String, Repo> = BTreeMap::new();
    for t in targets {
        for r in &t.repos {
            by_key
                .entry(r.full())
                .or_insert_with(|| Repo {
                    target_ids: vec![],
                    ..r.clone()
                })
                .target_ids
                .push(t.id.clone());
        }
    }
    let mut repos: Vec<Repo> = by_key.into_values().collect();
    repos.sort_by_key(|r| r.name.to_lowercase());
    repos
}

/// One job from GitHub's API, with its run's details.
fn map_job(j: &Value, r: &Value, pr_by_sha: Option<u64>, pr_by_branch: Option<u64>) -> Job {
    let status = str_of(&j["status"]);
    let raw_steps = j["steps"].as_array().map(Vec::as_slice).unwrap_or(&[]);
    let runner = j["runner_name"]
        .as_str()
        .filter(|s| !s.is_empty())
        .map(String::from);
    // GitHub stamps started_at on jobs that never got a runner (cancelled or skipped while
    // queued: no runner, no steps). Those never started.
    let never_started = status == "queued"
        || status == "waiting"
        || (status == "completed" && runner.is_none() && raw_steps.is_empty());
    Job {
        id: j["id"].as_u64().unwrap_or_default(),
        run_id: r["id"].as_u64().unwrap_or_default(),
        name: str_of(&j["name"]),
        workflow: str_of(&r["name"]),
        title: str_of(&r["display_title"]),
        pr: r["pull_requests"][0]["number"]
            .as_u64()
            .or(pr_by_sha)
            .or(pr_by_branch),
        branch: str_of(&r["head_branch"]),
        sha: r["head_sha"].as_str().map(String::from),
        attempt: r["run_attempt"].as_u64().unwrap_or(1),
        event: str_of(&r["event"]),
        actor: r["actor"]["login"].as_str().map(String::from),
        author: crate::authors::author_of(
            r["actor"]["login"].as_str(),
            r["actor"]["type"].as_str(),
            r["head_branch"].as_str().unwrap_or_default(),
            r["head_commit"]["message"].as_str(),
        ),
        labels: j["labels"]
            .as_array()
            .map(|ls| {
                ls.iter()
                    .filter_map(|l| l.as_str().map(String::from))
                    .collect()
            })
            .unwrap_or_default(),
        label: String::new(),
        target_id: String::new(),
        conclusion: j["conclusion"].as_str().map(String::from),
        created_at: time_of(&j["created_at"]).or_else(|| time_of(&r["created_at"])),
        started_at: if never_started {
            None
        } else {
            time_of(&j["started_at"])
        },
        completed_at: time_of(&j["completed_at"]),
        runner,
        url: str_of(&j["html_url"]),
        status,
        // Cleanup steps ("Post …", "Complete job") would only pad the count.
        steps: raw_steps
            .iter()
            .filter(|s| {
                let n = s["name"].as_str().unwrap_or_default();
                !n.starts_with("Post ") && !n.starts_with("Complete job")
            })
            .map(|s| Step {
                name: step_name(s["name"].as_str().unwrap_or_default()),
                status: str_of(&s["status"]),
                conclusion: s["conclusion"].as_str().map(String::from),
                ms: match (time_of(&s["started_at"]), time_of(&s["completed_at"])) {
                    (Some(a), Some(b)) => Some(b - a),
                    _ => None,
                },
            })
            .collect(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    /// A one-shot HTTP server: one answer per request, and the requests it saw. Stops after a
    /// few seconds without one, so a test expecting too many requests fails instead of hanging.
    type Answer = (u16, Vec<(&'static str, String)>, String);
    fn serve(answers: Vec<Answer>) -> (String, std::thread::JoinHandle<Vec<String>>) {
        serve_for(answers, std::time::Duration::from_secs(3))
    }

    /// serve, waiting `wait` for each answer: a short wait when no request is expected.
    fn serve_for(
        answers: Vec<Answer>,
        wait: std::time::Duration,
    ) -> (String, std::thread::JoinHandle<Vec<String>>) {
        use std::io::{Read, Write};
        let l = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        l.set_nonblocking(true).unwrap();
        let base = format!("http://{}", l.local_addr().unwrap());
        let h = std::thread::spawn(move || {
            let mut seen = vec![];
            let deadline = std::time::Instant::now() + wait;
            for (status, headers, body) in answers {
                let mut s = loop {
                    match l.accept() {
                        Ok((s, _)) => break s,
                        Err(e) if e.kind() == std::io::ErrorKind::WouldBlock => {
                            if std::time::Instant::now() > deadline {
                                return seen;
                            }
                            std::thread::sleep(std::time::Duration::from_millis(5));
                        }
                        Err(e) => panic!("{e}"),
                    }
                };
                s.set_nonblocking(false).unwrap();
                let mut buf = [0u8; 8192];
                let n = s.read(&mut buf).unwrap();
                seen.push(String::from_utf8_lossy(&buf[..n]).to_string());
                let mut out = format!(
                    "HTTP/1.1 {status} X\r\nContent-Length: {}\r\nConnection: close\r\n",
                    body.len()
                );
                for (k, v) in headers {
                    out.push_str(&format!("{k}: {v}\r\n"));
                }
                out.push_str("\r\n");
                out.push_str(&body);
                s.write_all(out.as_bytes()).unwrap();
            }
            seen
        });
        (base, h)
    }

    /// A poller watching one repo through one SSH target with the given label.
    fn watched(base: &str) -> Poller {
        let p = Poller::with_github(
            crate::config::Config::default(),
            Settings::default(),
            GitHub::at(base, "t"),
        );
        let t = crate::config::Target {
            id: "t1".into(),
            name: "Pi".into(),
            source: "ssh".into(),
            hosts: vec![],
            repos: vec![],
            group: String::new(),
            instance: false,
            host: String::new(),
            label: "pi-k3s".into(),
            slots_per_node: None,
            enabled: true,
        };
        let mut s = p.state.lock().unwrap();
        s.targets = vec![blank_target(&t, None)];
        s.repos = vec![Repo {
            owner: "acme".into(),
            name: "app".into(),
            url: "https://github.com/acme/app".into(),
            target_ids: vec!["t1".into()],
        }];
        drop(s);
        p
    }

    fn runs_body(attempt: u64) -> String {
        json!({"workflow_runs": [{"id": 7, "name": "CI", "display_title": "Fix it", "head_branch": "fix",
            "head_sha": "abc1234", "run_attempt": attempt, "event": "push", "status": "completed",
            "actor": {"login": "dev"}, "pull_requests": [], "created_at": "2026-12-07T00:00:00Z"}]})
        .to_string()
    }

    fn jobs_body() -> String {
        json!({"jobs": [{"id": 70, "name": "test", "status": "completed", "conclusion": "success",
            "labels": ["pi-k3s"], "created_at": "2026-12-07T00:00:00Z",
            "started_at": "2026-12-07T00:01:00Z", "completed_at": "2026-12-07T00:02:00Z", "steps": []}]})
        .to_string()
    }

    #[test]
    fn a_rerun_reopens_a_finished_run() {
        let (base, server) = serve(vec![
            (200, vec![], runs_body(1)),
            (404, vec![], "{}".into()),
            (200, vec![], jobs_body()),
            (200, vec![], runs_body(2)),
            (404, vec![], "{}".into()),
            (200, vec![], jobs_body()),
        ]);
        let mut p = watched(&base);
        p.poll_github();
        p.poll_github();
        let seen = server.join().unwrap();
        assert_eq!(
            seen.iter().filter(|r| r.contains("/jobs?")).count(),
            2,
            "a re-run asks for its jobs again"
        );
        assert_eq!(p.state.lock().unwrap().jobs["acme/app"].len(), 1);
    }

    #[test]
    fn a_rate_limit_pauses_polling_until_it_resets() {
        let (base, server) = serve(vec![(
            403,
            vec![
                ("x-ratelimit-remaining", "0".to_string()),
                ("x-ratelimit-reset", "9999999999".to_string()),
            ],
            "{}".into(),
        )]);
        let mut p = watched(&base);
        p.poll_github();
        let until = Some(9_999_999_999_000);
        assert_eq!(p.state.lock().unwrap().github.paused_until, until);
        p.poll_github(); // paused: no request, nothing changes
        assert_eq!(p.state.lock().unwrap().github.paused_until, until);
        server.join().unwrap();
    }

    #[test]
    fn a_304_reuses_the_cached_body() {
        let (base, server) = serve(vec![
            (
                200,
                vec![("ETag", "\"v1\"".to_string())],
                "{\"ok\":true}".into(),
            ),
            (304, vec![], String::new()),
        ]);
        let gh = GitHub::at(&base, "t");
        assert_eq!(gh.get("/repos/acme/app").unwrap()["ok"], json!(true));
        assert_eq!(gh.get("/repos/acme/app").unwrap()["ok"], json!(true));
        let seen = server.join().unwrap();
        assert!(
            seen[1].to_lowercase().contains("if-none-match: \"v1\""),
            "the second ask is conditional: {}",
            seen[1]
        );
    }

    #[test]
    fn a_rate_limited_answer_says_when() {
        let (base, server) = serve(vec![(
            403,
            vec![
                ("x-ratelimit-remaining", "0".to_string()),
                ("x-ratelimit-reset", "9999999999".to_string()),
            ],
            "{}".into(),
        )]);
        let gh = GitHub::at(&base, "t");
        match gh.get("/x") {
            Err(GhError::RateLimited(until)) => assert_eq!(until, 9_999_999_999_000),
            _ => panic!("expected a rate-limited error"),
        }
        server.join().unwrap();
    }

    #[test]
    fn quantities() {
        assert_eq!(cpu_m(&json!("250m")), Some(250.0));
        assert_eq!(cpu_m(&json!("4")), Some(4000.0));
        assert_eq!(cpu_m(&json!("1500000n")), Some(1.5));
        assert_eq!(bytes(&json!("1Ki")), Some(1024.0));
        assert_eq!(bytes(&json!("2G")), Some(2e9));
        assert_eq!(bytes(&json!("123")), Some(123.0));
        assert_eq!(bytes(&json!("nope")), None);
    }

    #[test]
    fn times() {
        assert_eq!(parse_time("1970-01-01T00:00:00Z"), Some(0));
        assert_eq!(parse_time("2026-12-07T00:29:14Z"), Some(1_796_603_354_000));
        assert_eq!(
            parse_time("2026-12-07T02:29:14.5+02:00"),
            Some(1_796_603_354_500)
        );
        assert_eq!(parse_time("yesterday"), None);
        // A malformed offset is refused, never a panic on a slice through a multi-byte character.
        assert_eq!(parse_time("2026-12-07T00:29:14+€23"), None);
        assert_eq!(parse_time("2026-12-07T00:29:14+0x:30"), None);
        assert_eq!(
            parse_time("2026-12-07T00:29:14+05:30"),
            Some(1_796_583_554_000)
        );
    }

    #[test]
    fn history_parsing_skips_damaged_lines() {
        let text = [
            r#"{"id":1,"repo":"acme/app","name":"test"}"#,
            "",
            "not json",
            "{",
            r#"{"id":"x","repo":"a/b"}"#,    // id isn't a number
            r#"{"id":2}"#,                   // no repo
            r#"{"id":3,"repo":7}"#,          // repo isn't text
            r#"{"id":4,"repo":"acme/web"}"#, // no name: still kept, like the page
        ]
        .join("\n");
        assert_eq!(
            parse_history(&text)
                .iter()
                .map(|r| r.id)
                .collect::<Vec<_>>(),
            vec![1, 4]
        );
        assert!(parse_history("").is_empty());
    }

    #[test]
    fn step_names() {
        assert_eq!(
            step_name("Run actions/checkout@3d3c1a2b"),
            "actions/checkout"
        );
        assert_eq!(step_name("Run actions/setup-node@v4"), "actions/setup-node");
        assert_eq!(step_name("Run npm test"), "Run npm test");
    }

    #[test]
    fn snapshot_parsing() {
        let data = json!({
            "ars": {"items": [{
                "metadata": {"namespace": "arc-web"},
                "spec": {"githubConfigUrl": "https://github.com/acme/web",
                         "template": {"spec": {"containers": [{"resources": {"requests": {"cpu": "1200m"}}}]}}}
            }]},
            "nodes": {"items": [{
                "metadata": {"name": "pi", "labels": {"node-role.kubernetes.io/control-plane": "true", "kubernetes.io/arch": "arm64"}},
                "spec": {},
                "status": {"allocatable": {"cpu": "4", "memory": "8Gi"}, "conditions": [{"type": "Ready", "status": "True"}]}
            }]},
            "pods": {"items": [
                {"metadata": {"name": "r-1", "namespace": "arc-web"}, "spec": {"nodeName": "pi"},
                 "status": {"phase": "Running", "startTime": "2026-12-07T00:00:00Z"}},
                {"metadata": {"name": "other", "namespace": "kube-system"}, "spec": {}, "status": {"phase": "Running"}}
            ]},
            "nodeMetrics": null,
            "podMetrics": {"items": [{"metadata": {"name": "r-1"}, "containers": [{"usage": {"cpu": "500m", "memory": "1Gi"}}]}]},
            "vitals": {"hostname": "pi", "load": 1.5, "cpus": 4, "tempMilliC": 50000, "memTotal": 8, "memAvailable": 4, "uptime": 10, "throttled": null, "k3sRestarts": null}
        });
        let cfg = crate::config::Target {
            id: "t".into(),
            name: "garage".into(),
            source: "ssh".into(),
            hosts: vec!["pi".into()],
            repos: vec![],
            group: String::new(),
            instance: false,
            host: String::new(),
            label: "pi-k3s".into(),
            slots_per_node: None,
            enabled: true,
        };
        let mut t = blank_target(&cfg, None);
        apply_snapshot(&mut t, "pi", &data, 1).unwrap();
        assert!(t.ok);
        assert_eq!(t.repos[0].full(), "acme/web");
        assert_eq!(t.runner_cpu_m, 1200.0);
        assert_eq!(
            t.runner_requests,
            vec![RunnerRequest {
                repo: "acme/web".into(),
                cpu_m: Some(1200.0),
                mem: None
            }]
        );
        assert_eq!(t.nodes[0].cpu_m, 4000.0);
        assert!(t.nodes[0].control && t.nodes[0].ready);
        assert_eq!(t.pods.len(), 1);
        assert_eq!(t.pods[0].usage.as_ref().unwrap().cpu_m, 500.0);
        assert_eq!(t.vitals.unwrap().load, 1.5);

        // A reply that isn't a snapshot must not be recorded as a healthy, empty cluster.
        let mut empty = blank_target(&cfg, None);
        let err = apply_snapshot(&mut empty, "pi", &json!({}), 1).unwrap_err();
        assert!(err.contains("ars.items"), "{err}");
        assert!(!empty.ok);
    }

    /// A fake ssh that marks when it was asked and waits to be released, so the ask can be
    /// seen in flight: PITWALL_SSH is the seam the CLI's fake cluster uses too.
    #[cfg(unix)]
    #[test]
    fn asked_at_is_set_while_a_snapshot_is_in_flight() {
        use std::os::unix::fs::PermissionsExt;
        use std::time::{Duration, Instant};

        let dir = std::env::temp_dir().join(format!("pitwall-asked-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let ssh = dir.join("ssh");
        let mark = dir.join("asked");
        let release = dir.join("release");
        std::fs::write(
            &ssh,
            r#"#!/bin/sh
: > "$PITWALL_ASKED_MARK"
while [ ! -f "$PITWALL_ASKED_RELEASE" ]; do sleep 0.01; done
printf '%s' '{"ars":{"items":[]},"nodes":{"items":[]},"pods":{"items":[]}}'
"#,
        )
        .unwrap();
        std::fs::set_permissions(&ssh, std::fs::Permissions::from_mode(0o755)).unwrap();
        struct Env;
        impl Drop for Env {
            fn drop(&mut self) {
                for k in ["PITWALL_SSH", "PITWALL_ASKED_MARK", "PITWALL_ASKED_RELEASE"] {
                    std::env::remove_var(k);
                }
                let _ = std::fs::remove_dir_all(
                    std::env::temp_dir().join(format!("pitwall-asked-{}", std::process::id())),
                );
            }
        }
        std::env::set_var("PITWALL_SSH", &ssh);
        std::env::set_var("PITWALL_ASKED_MARK", &mark);
        std::env::set_var("PITWALL_ASKED_RELEASE", &release);
        let _env = Env;

        let target = crate::config::Target {
            id: "t".into(),
            name: "Pi".into(),
            source: "ssh".into(),
            hosts: vec!["pi".into()],
            repos: vec![],
            group: String::new(),
            instance: false,
            host: String::new(),
            label: "pi-k3s".into(),
            slots_per_node: None,
            enabled: true,
        };
        let mut p = Poller::new(
            crate::config::Config {
                targets: vec![target],
            },
            Settings::default(),
        );
        let state = p.state.clone();
        let mut in_flight = false;
        std::thread::scope(|s| {
            let poll = s.spawn(|| p.poll_targets());
            let deadline = Instant::now() + Duration::from_secs(10);
            while !mark.exists() && Instant::now() < deadline {
                std::thread::sleep(Duration::from_millis(5));
            }
            in_flight = mark.exists() && state.lock().unwrap().targets[0].asked_at.is_some();
            // Always let the fake ssh finish, so a failure can't hang the test.
            std::fs::write(&release, "").unwrap();
            poll.join().unwrap();
        });
        assert!(in_flight, "asked while the snapshot is in flight");
        assert_eq!(
            state.lock().unwrap().targets[0].asked_at,
            None,
            "cleared once it landed"
        );
    }

    #[test]
    fn jobs_from_github() {
        let run = json!({"id": 7, "name": "CI", "display_title": "Fix it", "head_branch": "fix", "event": "pull_request",
                         "run_attempt": 1, "pull_requests": [], "actor": {"login": "dev"}});
        let job = json!({"id": 70, "name": "test", "status": "queued", "conclusion": null, "labels": ["pi-k3s"],
                         "created_at": "2026-12-07T00:00:00Z", "started_at": "2026-12-07T00:00:00Z", "steps": []});
        let j = map_job(&job, &run, None, Some(12));
        assert_eq!(j.pr, Some(12));
        assert_eq!(j.started_at, None, "a queued job hasn't started");
        // Cancelled while queued: completed, no runner, no steps. Never started, whatever
        // GitHub's started_at says.
        let killed = json!({"id": 71, "name": "test", "status": "completed", "conclusion": "cancelled",
                            "started_at": "2026-12-07T00:00:01Z", "steps": []});
        assert_eq!(map_job(&killed, &run, None, None).started_at, None);
        let j = map_job(&job, &run, Some(9), Some(12));
        assert_eq!(j.pr, Some(9), "a commit names its pull request exactly");
        assert_eq!(j.started_at, None, "a queued job hasn't started");
        assert_eq!(j.labels, vec!["pi-k3s"]);
    }

    // ---------- GitLab ----------

    fn gitlab_target(base: &str, repos: &[&str]) -> crate::config::Target {
        crate::config::Target {
            id: "g1".into(),
            name: "GitLab".into(),
            source: "gitlab".into(),
            hosts: vec![],
            repos: repos.iter().map(|r| r.to_string()).collect(),
            group: String::new(),
            instance: false,
            host: base.into(),
            label: "gl-runner".into(),
            slots_per_node: None,
            enabled: true,
        }
    }

    /// A GitLab target reading a group's runners (and no projects, or the ones given).
    fn gitlab_group(base: &str, group: &str, repos: &[&str]) -> crate::config::Target {
        let mut t = gitlab_target(base, repos);
        t.group = group.into();
        t
    }

    fn gitlab_poller(t: crate::config::Target, token: &str, gh_base: &str) -> Poller {
        let mut p = Poller::with_github(
            crate::config::Config { targets: vec![t] },
            Settings::default(),
            GitHub::at(gh_base, "t"),
        );
        p.gitlab_token = Some(token.into());
        p
    }

    /// A GitLab job as its API lists it, overridable field by field.
    fn gitlab_job(id: u64, over: Value) -> Value {
        let mut j = json!({
            "id": id,
            "name": format!("job-{id}"),
            "stage": "test",
            "ref": "main",
            "status": "running",
            "created_at": "2026-01-10T11:00:00Z",
            "started_at": "2026-01-10T11:01:00Z",
            "finished_at": null,
            "tag_list": ["gl-runner"],
            "runner": {"id": 4, "description": "linux-4"},
            "pipeline": {"id": 99},
            "web_url": format!("https://gitlab.com/group/app/-/jobs/{id}")
        });
        for (k, v) in over.as_object().into_iter().flatten() {
            j[k.as_str()] = v.clone();
        }
        j
    }

    #[test]
    fn gitlab_runners_become_nodes() {
        let body = json!([
            {"id": 2, "description": "linux-2", "online": false, "status": "offline"},
            {"id": 1, "description": "linux-1", "online": true, "status": "online"},
            {"id": 3, "description": "", "online": false, "status": "online"}
        ])
        .to_string();
        let (base, server) = serve(vec![
            (200, vec![], body),
            (200, vec![], "[]".into()),
            (200, vec![], "[]".into()),
            (200, vec![], "[]".into()),
        ]);
        let mut p = gitlab_poller(
            gitlab_target(&base, &["group/app"]),
            "gl-token",
            "http://127.0.0.1:1",
        );
        p.poll_targets();
        {
            let state = p.state.lock().unwrap();
            let t = &state.targets[0];
            assert!(t.ok);
            assert_eq!(t.error, None);
            let got: Vec<_> = t
                .nodes
                .iter()
                .map(|n| {
                    (
                        n.name.as_str(),
                        n.ready,
                        n.slots_fixed,
                        n.runner,
                        n.usage.is_none(),
                    )
                })
                .collect();
            assert_eq!(
                got,
                vec![
                    ("linux-1", true, Some(1), true, true),
                    ("linux-2", false, Some(1), true, true),
                    ("runner-3", true, Some(1), true, true),
                ]
            );
            assert_eq!(state.repos[0].full(), "group/app");
        }
        let seen = server.join().unwrap();
        assert!(
            seen[0].starts_with("GET /api/v4/projects/group%2Fapp/runners?per_page=100 "),
            "{}",
            seen[0]
        );
        assert!(
            seen[0].to_lowercase().contains("private-token: gl-token"),
            "{}",
            seen[0]
        );
        assert!(
            seen[1].starts_with("GET /api/v4/projects/group%2Fapp/jobs?per_page=100 "),
            "{}",
            seen[1]
        );
        assert!(
            seen[1].to_lowercase().contains("private-token: gl-token"),
            "{}",
            seen[1]
        );
    }

    #[test]
    fn gitlab_subgroup_project_is_one_path() {
        let full = "group/sub/project";
        let (base, server) = serve(vec![
            (
                200,
                vec![],
                json!([{"id": 1, "description": "nested-1", "online": true}]).to_string(),
            ),
            (
                200,
                vec![],
                json!([gitlab_job(
                    1,
                    json!({"project": {"path_with_namespace": full}})
                )])
                .to_string(),
            ),
            (200, vec![], "[]".into()),
        ]);
        let mut p = gitlab_poller(
            gitlab_target(&base, &[full]),
            "gl-token",
            "http://127.0.0.1:1",
        );
        p.poll_targets();
        p.poll_github();
        {
            let state = p.state.lock().unwrap();
            let t = &state.targets[0];
            assert!(t.ok);
            assert_eq!(t.error, None);
            assert_eq!(
                t.nodes.iter().map(|n| n.name.as_str()).collect::<Vec<_>>(),
                ["nested-1"],
                "the nested project's runners are the target's nodes"
            );
            let r = &state.repos[0];
            assert_eq!(
                (r.owner.as_str(), r.name.as_str(), r.full()),
                ("group/sub", "project", full.to_string()),
                "owner is every segment but the last, so the full path is unchanged"
            );
            assert_eq!(r.url, format!("{base}/{full}"));
            let js = &state.jobs[full];
            assert_eq!(js.len(), 1);
            assert_eq!(
                crate::model::views(full, js)[0].repo,
                "project",
                "the short name is the last segment"
            );
        }
        let seen = server.join().unwrap();
        assert!(
            seen[0].starts_with("GET /api/v4/projects/group%2Fsub%2Fproject/runners?per_page=100 "),
            "the whole path is one encoded segment: {}",
            seen[0]
        );
        assert!(
            seen[1].starts_with("GET /api/v4/projects/group%2Fsub%2Fproject/jobs?per_page=100 "),
            "{}",
            seen[1]
        );
    }

    #[test]
    fn gitlab_project_jobs_follow_pages() {
        let (base, server) = serve(vec![
            (200, vec![], "[]".into()),
            (
                200,
                vec![("x-next-page", "2".into())],
                json!([gitlab_job(1, json!({}))]).to_string(),
            ),
            (
                200,
                vec![],
                json!([gitlab_job(2, json!({"created_at": "2026-01-10T12:00:00Z"}))]).to_string(),
            ),
        ]);
        let mut p = gitlab_poller(
            gitlab_target(&base, &["group/app"]),
            "gl-token",
            "http://127.0.0.1:1",
        );
        p.poll_targets();
        p.poll_github();
        {
            let state = p.state.lock().unwrap();
            assert_eq!(state.targets[0].error, None);
            assert_eq!(
                state.jobs["group/app"]
                    .iter()
                    .map(|j| j.id)
                    .collect::<Vec<_>>(),
                vec![2, 1],
                "jobs from both pages, newest first"
            );
        }
        let seen = server.join().unwrap();
        assert!(
            seen[1].starts_with("GET /api/v4/projects/group%2Fapp/jobs?per_page=100 "),
            "{}",
            seen[1]
        );
        assert!(
            seen[2].starts_with("GET /api/v4/projects/group%2Fapp/jobs?per_page=100&page=2 "),
            "x-next-page is appended as page=2, keeping the query: {}",
            seen[2]
        );
    }

    #[test]
    fn gitlab_list_pages_are_capped() {
        let mut answers: Vec<Answer> = vec![(200, vec![], "[]".into())];
        for page in 1..=5u64 {
            answers.push((
                200,
                vec![("x-next-page", (page + 1).to_string())],
                json!([gitlab_job(page, json!({}))]).to_string(),
            ));
        }
        let (base, server) = serve(answers);
        let mut p = gitlab_poller(
            gitlab_target(&base, &["group/app"]),
            "gl-token",
            "http://127.0.0.1:1",
        );
        p.poll_targets();
        p.poll_github();
        {
            let state = p.state.lock().unwrap();
            let ids: Vec<u64> = state.jobs["group/app"].iter().map(|j| j.id).collect();
            assert_eq!(ids.len(), 5, "five pages at most (500 items)");
        }
        let seen = server.join().unwrap();
        let asked: Vec<&String> = seen
            .iter()
            .filter(|r| r.contains("/jobs?per_page=100"))
            .collect();
        assert_eq!(asked.len(), 5, "the sixth answer is never asked for");
        assert!(
            asked[4].starts_with("GET /api/v4/projects/group%2Fapp/jobs?per_page=100&page=5 "),
            "{}",
            asked[4]
        );
    }

    #[test]
    fn a_failing_gitlab_second_page_is_the_sources_error() {
        let (base, server) = serve(vec![
            (200, vec![], "[]".into()),
            (
                200,
                vec![("x-next-page", "2".into())],
                json!([gitlab_job(1, json!({}))]).to_string(),
            ),
            (500, vec![], "{}".into()),
        ]);
        let mut p = gitlab_poller(
            gitlab_target(&base, &["group/app"]),
            "gl-token",
            "http://127.0.0.1:1",
        );
        p.poll_targets();
        p.poll_github();
        {
            let state = p.state.lock().unwrap();
            let t = &state.targets[0];
            assert!(t.ok, "the runners answered, so the target is a warning");
            let error = t.error.as_deref().unwrap_or_default();
            assert!(error.contains("group/app"), "{error}");
            assert!(error.contains("GitLab 500"), "{error}");
            assert!(
                !state.jobs.contains_key("group/app"),
                "the first page is not kept on its own"
            );
        }
        server.join().unwrap();
    }

    #[test]
    fn gitlab_instance_runners_follow_pages() {
        let (base, server) = serve(vec![
            (
                200,
                vec![("x-next-page", "2".into())],
                json!([{"id": 1, "description": "a", "online": true}]).to_string(),
            ),
            (
                200,
                vec![],
                json!([{"id": 2, "description": "b", "online": true}]).to_string(),
            ),
            (200, vec![], "[]".into()),
            (200, vec![], "[]".into()),
        ]);
        let mut t = gitlab_target(&base, &[]);
        t.instance = true;
        let mut p = gitlab_poller(t, "gl-token", "http://127.0.0.1:1");
        p.poll_targets();
        {
            let state = p.state.lock().unwrap();
            let names: Vec<&str> = state.targets[0]
                .nodes
                .iter()
                .map(|n| n.name.as_str())
                .collect();
            assert_eq!(names, vec!["a", "b"], "runners from both pages");
        }
        let seen = server.join().unwrap();
        assert!(
            seen[1].starts_with("GET /api/v4/runners?per_page=100&page=2 "),
            "the second page keeps the query string: {}",
            seen[1]
        );
    }

    #[test]
    fn gitlab_group_runners_become_nodes_too() {
        let group_body = json!([
            {"id": 1, "description": "shared", "online": true},
            {"id": 3, "description": "group-3", "online": false, "status": "offline"}
        ])
        .to_string();
        let project_body = json!([
            {"id": 1, "description": "shared again", "online": false},
            {"id": 2, "description": "proj-2", "online": true}
        ])
        .to_string();
        let (base, server) = serve(vec![
            (200, vec![], group_body),
            (200, vec![], project_body),
            (200, vec![], "[]".into()),
            (200, vec![], "[]".into()),
            (200, vec![], "[]".into()),
            (200, vec![], "[]".into()),
        ]);
        let mut p = gitlab_poller(
            gitlab_group(&base, "platform/team", &["group/app"]),
            "gl-token",
            "http://127.0.0.1:1",
        );
        p.poll_targets();
        {
            let state = p.state.lock().unwrap();
            let t = &state.targets[0];
            assert!(t.ok);
            assert_eq!(t.error, None);
            let got: Vec<_> = t.nodes.iter().map(|n| (n.name.as_str(), n.ready)).collect();
            assert_eq!(
                got,
                vec![("group-3", false), ("proj-2", true), ("shared", true)],
                "the group's and the project's runners, each id once, the group's answer first"
            );
        }
        let seen = server.join().unwrap();
        assert_eq!(
            seen.len(),
            6,
            "the group's runners, the project's runners, the group's projects, its jobs, and the two online runners' jobs"
        );
        assert!(
            seen[0].starts_with("GET /api/v4/groups/platform%2Fteam/runners?per_page=100 "),
            "a subgroup is one encoded path: {}",
            seen[0]
        );
        assert!(seen[0].to_lowercase().contains("private-token: gl-token"));
        assert!(
            seen[1].starts_with("GET /api/v4/projects/group%2Fapp/runners?per_page=100 "),
            "{}",
            seen[1]
        );
        assert!(
            seen[2].starts_with("GET /api/v4/groups/platform%2Fteam/projects?per_page=100"),
            "{}",
            seen[2]
        );
        assert!(
            seen[3].starts_with("GET /api/v4/projects/group%2Fapp/jobs?per_page=100 "),
            "{}",
            seen[3]
        );
    }

    #[test]
    fn gitlab_instance_runners_become_nodes_and_are_deduplicated() {
        let instance_body = json!([
            {"id": 1, "description": "shared", "online": true},
            {"id": 4, "description": "instance-4", "online": false, "status": "offline"}
        ])
        .to_string();
        let group_body = json!([
            {"id": 1, "description": "shared again", "online": false},
            {"id": 2, "description": "group-2", "online": true}
        ])
        .to_string();
        let project_body = json!([
            {"id": 2, "description": "proj-2 again", "online": true},
            {"id": 3, "description": "proj-3", "online": true}
        ])
        .to_string();
        let (base, server) = serve(vec![
            (200, vec![], instance_body),
            (200, vec![], group_body),
            (200, vec![], project_body),
            (200, vec![], "[]".into()),
            (200, vec![], "[]".into()),
            (200, vec![], "[]".into()),
            (200, vec![], "[]".into()),
            (200, vec![], "[]".into()),
        ]);
        let mut t = gitlab_group(&base, "platform", &["group/app"]);
        t.instance = true;
        let mut p = gitlab_poller(t, "gl-token", "http://127.0.0.1:1");
        p.poll_targets();
        {
            let state = p.state.lock().unwrap();
            let t = &state.targets[0];
            assert!(t.ok);
            assert_eq!(t.error, None);
            let got: Vec<_> = t.nodes.iter().map(|n| (n.name.as_str(), n.ready)).collect();
            assert_eq!(
                got,
                vec![
                    ("group-2", true),
                    ("instance-4", false),
                    ("proj-3", true),
                    ("shared", true),
                ],
                "each runner id once, and the instance's answer for it comes first"
            );
        }
        let seen = server.join().unwrap();
        assert_eq!(
            seen.len(),
            8,
            "instance, group and project runners, the group's projects, its jobs, and the three online runners' jobs"
        );
        assert!(
            seen[0].starts_with("GET /api/v4/runners?per_page=100 "),
            "{}",
            seen[0]
        );
        assert!(
            seen[0].to_lowercase().contains("private-token: gl-token"),
            "{}",
            seen[0]
        );
        assert!(
            seen[1].starts_with("GET /api/v4/groups/platform/runners?per_page=100 "),
            "{}",
            seen[1]
        );
    }

    #[test]
    fn an_instance_only_gitlab_target_gets_its_runners_jobs_and_no_github_request() {
        let body = json!([{"id": 1, "description": "instance-1", "online": true}]).to_string();
        let running = json!([gitlab_job(
            5,
            json!({"project": {"path_with_namespace": "group/app"}})
        )])
        .to_string();
        let (gl, gl_server) = serve(vec![(200, vec![], body), (200, vec![], running)]);
        let (gh, gh_server) = serve_for(
            vec![(200, vec![], "{}".into())],
            std::time::Duration::from_millis(300),
        );
        let mut t = gitlab_target(&gl, &[]);
        t.instance = true;
        let mut p = gitlab_poller(t, "t", &gh);
        p.poll_targets();
        p.poll_github();
        let gl_seen = gl_server.join().unwrap();
        assert_eq!(
            gl_seen.len(),
            2,
            "the instance's runners, then what they run"
        );
        assert!(
            gl_seen[0].starts_with("GET /api/v4/runners?per_page=100 "),
            "{}",
            gl_seen[0]
        );
        assert!(
            gl_seen[1].starts_with("GET /api/v4/runners/1/jobs?status=running&per_page=100 "),
            "{}",
            gl_seen[1]
        );
        let gh_seen = gh_server.join().unwrap();
        assert!(
            gh_seen.is_empty(),
            "no GitHub request for an instance-only GitLab target: {gh_seen:?}"
        );
        let state = p.state.lock().unwrap();
        assert_eq!(state.targets[0].nodes[0].name, "instance-1");
        assert_eq!(
            state.jobs["group/app"][0].id, 5,
            "what the instance's runner is running"
        );
    }

    #[test]
    fn a_failing_gitlab_instance_keeps_project_runners() {
        let (base, server) = serve(vec![
            (401, vec![], "{}".into()),
            (
                200,
                vec![],
                json!([{"id": 1, "description": "app-1", "online": true}]).to_string(),
            ),
            (200, vec![], "[]".into()),
            (200, vec![], "[]".into()),
        ]);
        let mut t = gitlab_target(&base, &["group/app"]);
        t.instance = true;
        let mut p = gitlab_poller(t, "bad", "http://127.0.0.1:1");
        p.poll_targets();
        {
            let state = p.state.lock().unwrap();
            let t = &state.targets[0];
            assert!(t.ok);
            let error = t.error.as_deref().unwrap_or_default();
            assert!(error.contains("instance"), "{error}");
            assert!(error.contains("check GITLAB_TOKEN"), "{error}");
            assert_eq!(t.nodes.len(), 1);
            assert_eq!(t.nodes[0].name, "app-1");
        }
        server.join().unwrap();
    }

    #[test]
    fn a_failing_gitlab_project_keeps_instance_runners() {
        let (base, server) = serve(vec![
            (
                200,
                vec![],
                json!([{"id": 9, "description": "instance-9", "online": true}]).to_string(),
            ),
            (500, vec![], "{}".into()),
            (500, vec![], "{}".into()),
            (200, vec![], "[]".into()),
        ]);
        let mut t = gitlab_target(&base, &["group/app"]);
        t.instance = true;
        let mut p = gitlab_poller(t, "t", "http://127.0.0.1:1");
        p.poll_targets();
        {
            let state = p.state.lock().unwrap();
            let t = &state.targets[0];
            assert!(t.ok);
            assert!(
                t.error.as_deref().unwrap_or_default().contains("group/app"),
                "{:?}",
                t.error
            );
            assert_eq!(t.nodes.len(), 1);
            assert_eq!(t.nodes[0].name, "instance-9");
        }
        server.join().unwrap();
    }

    #[test]
    fn every_gitlab_runner_source_failing_is_an_error() {
        let (base, server) = serve(vec![(500, vec![], "{}".into()), (500, vec![], "{}".into())]);
        let mut t = gitlab_target(&base, &["group/app"]);
        t.instance = true;
        let mut p = gitlab_poller(t, "t", "http://127.0.0.1:1");
        p.poll_targets();
        {
            let state = p.state.lock().unwrap();
            let t = &state.targets[0];
            assert!(!t.ok);
            assert!(
                t.error.as_deref().unwrap_or_default().contains("instance"),
                "{:?}",
                t.error
            );
        }
        server.join().unwrap();
    }

    #[test]
    fn a_gitlab_group_only_target_gets_its_projects_jobs() {
        let group_body = json!([{"id": 1, "description": "group-1", "online": true}]).to_string();
        let projects_body = json!([
            {"path_with_namespace": "platform/team/app"},
            {"namespace": {"full_path": "platform/team"}, "path": "web"}
        ])
        .to_string();
        let app_jobs = json!([gitlab_job(1, json!({}))]).to_string();
        let web_jobs =
            json!([gitlab_job(2, json!({"created_at": "2026-01-10T12:00:00Z"}))]).to_string();
        let (gl, gl_server) = serve(vec![
            (200, vec![], group_body),
            (200, vec![], projects_body),
            (200, vec![], app_jobs),
            (200, vec![], web_jobs),
            (200, vec![], "[]".into()),
        ]);
        let (gh, gh_server) = serve_for(
            vec![(200, vec![], "{}".into())],
            std::time::Duration::from_millis(300),
        );
        let mut p = gitlab_poller(gitlab_group(&gl, "platform/team", &[]), "t", &gh);
        p.poll_targets();
        p.poll_github();
        let gl_seen = gl_server.join().unwrap();
        assert_eq!(
            gl_seen.len(),
            5,
            "the group's runners and projects, two projects' jobs, then the runner's"
        );
        assert!(
            gl_seen[1].starts_with(
                "GET /api/v4/groups/platform%2Fteam/projects?per_page=100&include_subgroups=true&archived=false&order_by=last_activity_at&sort=desc&simple=true "
            ),
            "the subgroup is one encoded path and the query bounds the answer: {}",
            gl_seen[1]
        );
        assert!(
            gl_seen[1].to_lowercase().contains("private-token: t"),
            "{}",
            gl_seen[1]
        );
        let gh_seen = gh_server.join().unwrap();
        assert!(
            gh_seen.is_empty(),
            "no GitHub request for a group-only GitLab target: {gh_seen:?}"
        );
        let state = p.state.lock().unwrap();
        assert_eq!(state.targets[0].nodes.len(), 1);
        let app = &state.jobs["platform/team/app"][0];
        assert_eq!(app.id, 1);
        assert_eq!(app.label, "gl-runner");
        assert_eq!(app.target_id, "g1");
        assert_eq!(
            state.jobs["platform/team/web"][0].id, 2,
            "the namespace and path when path_with_namespace is absent"
        );
    }

    #[test]
    fn a_gitlab_group_is_read_for_at_most_fifty_projects() {
        let projects: Vec<Value> = (1..=60)
            .map(|i| json!({"path_with_namespace": format!("platform/p{i}")}))
            .collect();
        let mut answers: Vec<Answer> = vec![
            (200, vec![], "[]".into()),
            (200, vec![], json!(projects).to_string()),
        ];
        for i in 1..=50 {
            answers.push((200, vec![], json!([gitlab_job(i, json!({}))]).to_string()));
        }
        let (gl, server) = serve(answers);
        let mut p = gitlab_poller(
            gitlab_group(&gl, "platform", &[]),
            "t",
            "http://127.0.0.1:1",
        );
        p.poll_targets();
        p.poll_github();
        let state = p.state.lock().unwrap();
        let t = &state.targets[0];
        assert_eq!(t.error, None, "the 51st project was not asked");
        assert_eq!(state.jobs.len(), 50);
        for i in 1..=50 {
            assert!(
                state.jobs.contains_key(&format!("platform/p{i}")),
                "p{i} is one of the first 50, newest activity first"
            );
        }
        assert!(!state.jobs.contains_key("platform/p51"));
        drop(state);
        assert_eq!(server.join().unwrap().len(), 52);
    }

    #[test]
    fn a_gitlab_project_listed_by_repos_and_group_yields_one_copy() {
        let jobs_body = json!([
            gitlab_job(1, json!({})),
            gitlab_job(2, json!({"created_at": "2026-01-10T12:00:00Z"}))
        ])
        .to_string();
        let (gl, server) = serve(vec![
            (200, vec![], "[]".into()),
            (200, vec![], "[]".into()),
            (
                200,
                vec![],
                json!([{"path_with_namespace": "group/app"}]).to_string(),
            ),
            (200, vec![], jobs_body),
        ]);
        let mut p = gitlab_poller(
            gitlab_group(&gl, "platform", &["group/app"]),
            "t",
            "http://127.0.0.1:1",
        );
        p.poll_targets();
        p.poll_github();
        let state = p.state.lock().unwrap();
        assert_eq!(state.targets[0].error, None);
        let jobs = &state.jobs["group/app"];
        assert_eq!(
            jobs.iter().map(|j| j.id).collect::<Vec<_>>(),
            vec![2, 1],
            "newest first, one copy each"
        );
        drop(state);
        assert_eq!(
            server.join().unwrap().len(),
            4,
            "the project's jobs were asked for once"
        );
    }

    #[test]
    fn a_failing_gitlab_group_projects_call_keeps_the_projects_jobs() {
        let group_runners =
            json!([{"id": 9, "description": "group-9", "online": true}]).to_string();
        let project_runners =
            json!([{"id": 1, "description": "app-1", "online": true}]).to_string();
        let jobs_body = json!([gitlab_job(1, json!({}))]).to_string();
        let (gl, server) = serve(vec![
            (200, vec![], group_runners),
            (200, vec![], project_runners),
            (500, vec![], "{}".into()),
            (200, vec![], jobs_body),
            (200, vec![], "[]".into()),
            (200, vec![], "[]".into()),
        ]);
        let mut p = gitlab_poller(
            gitlab_group(&gl, "platform", &["group/app"]),
            "t",
            "http://127.0.0.1:1",
        );
        p.poll_targets();
        p.poll_github();
        let state = p.state.lock().unwrap();
        let t = &state.targets[0];
        assert!(t.ok);
        let error = t.error.as_deref().unwrap_or_default();
        assert!(error.contains("group platform"), "{error}");
        assert_eq!(t.nodes.len(), 2, "the group's and the project's runners");
        assert_eq!(state.jobs["group/app"].len(), 1, "the repo's jobs are kept");
        drop(state);
        server.join().unwrap();
    }

    #[test]
    fn a_failing_gitlab_group_projects_call_keeps_the_last_good_jobs() {
        let jobs_body = json!([gitlab_job(1, json!({}))]).to_string();
        let (gl, server) = serve(vec![
            // First pass: the group lists one project and its jobs come back.
            (200, vec![], "[]".into()),
            (
                200,
                vec![],
                json!([{"path_with_namespace": "platform/app"}]).to_string(),
            ),
            (200, vec![], jobs_body),
            // Second pass: the group and the project both fail.
            (200, vec![], "[]".into()),
            (500, vec![], "{}".into()),
            (500, vec![], "{}".into()),
        ]);
        let mut p = gitlab_poller(
            gitlab_group(&gl, "platform", &[]),
            "t",
            "http://127.0.0.1:1",
        );
        p.poll_targets();
        p.poll_github();
        assert_eq!(p.state.lock().unwrap().jobs["platform/app"].len(), 1);
        p.poll_targets();
        p.poll_github();
        let state = p.state.lock().unwrap();
        assert_eq!(
            state.jobs["platform/app"].len(),
            1,
            "the last good list is kept when the group and the project both fail"
        );
        assert!(
            state.targets[0]
                .error
                .as_deref()
                .unwrap_or_default()
                .contains("group platform"),
            "{:?}",
            state.targets[0].error
        );
        drop(state);
        server.join().unwrap();
    }

    #[test]
    fn a_failing_gitlab_group_project_keeps_the_others() {
        let projects = json!([
            {"path_with_namespace": "platform/app"},
            {"path_with_namespace": "platform/web"}
        ])
        .to_string();
        let app_jobs = json!([gitlab_job(1, json!({}))]).to_string();
        let (gl, server) = serve(vec![
            (200, vec![], "[]".into()),
            (200, vec![], projects),
            (200, vec![], app_jobs),
            (500, vec![], "{}".into()),
        ]);
        let mut p = gitlab_poller(
            gitlab_group(&gl, "platform", &[]),
            "t",
            "http://127.0.0.1:1",
        );
        p.poll_targets();
        p.poll_github();
        let state = p.state.lock().unwrap();
        let t = &state.targets[0];
        assert!(t.ok);
        assert!(
            t.error
                .as_deref()
                .unwrap_or_default()
                .contains("platform/web"),
            "{:?}",
            t.error
        );
        assert_eq!(state.jobs["platform/app"].len(), 1);
        assert!(!state.jobs.contains_key("platform/web"));
        drop(state);
        server.join().unwrap();
    }

    #[test]
    fn a_failing_gitlab_group_keeps_project_runners() {
        let (base, server) = serve(vec![
            (500, vec![], "{}".into()),
            (
                200,
                vec![],
                json!([{"id": 1, "description": "app-1", "online": true}]).to_string(),
            ),
            (200, vec![], "[]".into()),
            (200, vec![], "[]".into()),
            (200, vec![], "[]".into()),
        ]);
        let mut p = gitlab_poller(
            gitlab_group(&base, "platform", &["group/app"]),
            "t",
            "http://127.0.0.1:1",
        );
        p.poll_targets();
        {
            let state = p.state.lock().unwrap();
            let t = &state.targets[0];
            assert!(t.ok);
            assert!(
                t.error.as_deref().unwrap_or_default().contains("platform"),
                "{:?}",
                t.error
            );
            assert_eq!(t.nodes.len(), 1);
            assert_eq!(t.nodes[0].name, "app-1");
        }
        server.join().unwrap();
    }

    #[test]
    fn a_failing_gitlab_project_keeps_group_runners() {
        let (base, server) = serve(vec![
            (
                200,
                vec![],
                json!([{"id": 9, "description": "group-9", "online": true}]).to_string(),
            ),
            (500, vec![], "{}".into()),
            (200, vec![], "[]".into()),
            (500, vec![], "{}".into()),
            (200, vec![], "[]".into()),
        ]);
        let mut p = gitlab_poller(
            gitlab_group(&base, "platform", &["group/app"]),
            "t",
            "http://127.0.0.1:1",
        );
        p.poll_targets();
        {
            let state = p.state.lock().unwrap();
            let t = &state.targets[0];
            assert!(t.ok);
            assert!(
                t.error.as_deref().unwrap_or_default().contains("group/app"),
                "{:?}",
                t.error
            );
            assert_eq!(t.nodes.len(), 1);
            assert_eq!(t.nodes[0].name, "group-9");
        }
        server.join().unwrap();
    }

    #[test]
    fn a_failing_gitlab_project_keeps_the_others() {
        let (base, server) = serve(vec![
            (
                200,
                vec![],
                json!([{"id": 1, "description": "app-1", "online": true}]).to_string(),
            ),
            (500, vec![], "{}".into()),
            (200, vec![], json!([gitlab_job(1, json!({}))]).to_string()),
            (500, vec![], "{}".into()),
            (200, vec![], "[]".into()),
        ]);
        let mut p = gitlab_poller(
            gitlab_target(&base, &["group/app", "group/web"]),
            "t",
            "http://127.0.0.1:1",
        );
        p.poll_targets();
        p.poll_github();
        let state = p.state.lock().unwrap();
        let t = &state.targets[0];
        assert!(t.ok);
        assert!(
            t.error.as_deref().unwrap_or_default().contains("group/web"),
            "{:?}",
            t.error
        );
        assert_eq!(t.nodes.len(), 1);
        assert_eq!(t.nodes[0].name, "app-1");
        assert_eq!(state.jobs["group/app"].len(), 1, "the other project's jobs");
        assert!(!state.jobs.contains_key("group/web"));
        drop(state);
        server.join().unwrap();
    }

    #[test]
    fn gitlab_jobs_become_the_pollers_jobs() {
        let jobs_body = json!([
            gitlab_job(
                1,
                json!({"status": "running", "name": "rspec", "stage": "test", "ref": "feature/x"})
            ),
            gitlab_job(
                2,
                json!({"status": "pending", "ref": "refs/merge-requests/12/head",
                "created_at": "2026-01-10T11:05:00Z", "started_at": null})
            )
        ])
        .to_string();
        let (base, server) = serve(vec![
            (200, vec![], "[]".into()),
            (200, vec![], jobs_body),
            (200, vec![], "[]".into()),
        ]);
        let mut p = gitlab_poller(
            gitlab_target(&base, &["group/app"]),
            "gl-token",
            "http://127.0.0.1:1",
        );
        p.poll_targets();
        p.poll_github();
        let state = p.state.lock().unwrap();
        let jobs = &state.jobs["group/app"];
        assert_eq!(
            jobs.iter().map(|j| j.id).collect::<Vec<_>>(),
            vec![2, 1],
            "newest first"
        );
        let by_id: HashMap<u64, &Job> = jobs.iter().map(|j| (j.id, j)).collect();
        let run = by_id[&1];
        assert_eq!(run.status, "in_progress");
        assert_eq!(run.conclusion, None);
        assert_eq!(run.run_id, 99);
        assert_eq!(run.name, "rspec");
        assert_eq!(run.workflow, "test");
        assert_eq!(run.title, "feature/x");
        assert_eq!(run.branch, "feature/x");
        assert_eq!(run.sha, None);
        assert_eq!(run.attempt, 1);
        assert_eq!(run.event, "push");
        assert_eq!(run.actor, None);
        assert_eq!(run.author.kind, crate::authors::AuthorKind::Human);
        assert_eq!(run.author.name, "someone", "from the branch alone");
        assert_eq!(run.author.login, "");
        assert_eq!(run.labels, vec!["gl-runner"]);
        assert_eq!(run.label, "gl-runner");
        assert_eq!(run.target_id, "g1");
        assert_eq!(run.runner.as_deref(), Some("linux-4"));
        assert_eq!(run.url, "https://gitlab.com/group/app/-/jobs/1");
        assert!(run.steps.is_empty());
        assert_eq!(run.created_at, parse_time("2026-01-10T11:00:00Z"));
        assert_eq!(run.started_at, parse_time("2026-01-10T11:01:00Z"));
        assert_eq!(run.completed_at, None);
        let waiting = by_id[&2];
        assert_eq!(waiting.status, "queued");
        assert_eq!(waiting.pr, Some(12), "a merge-request ref names its PR");
        assert_eq!(waiting.started_at, None);
        assert_eq!(waiting.completed_at, None);
        drop(state);
        server.join().unwrap();
    }

    #[test]
    fn gitlab_job_times_and_branch_fall_back_to_the_queue_and_pipeline() {
        let jobs_body = json!([
            gitlab_job(
                1,
                json!({
                    "created_at": null,
                    "started_at": "2026-01-10T11:01:00Z",
                    "queued_duration": 42.5,
                    "pipeline": {"id": 99, "created_at": "2026-01-10T10:00:00Z"}
                })
            ),
            gitlab_job(
                2,
                json!({
                    "created_at": null,
                    "started_at": null,
                    "queued_duration": 30,
                    "pipeline": {"id": 99, "created_at": "2026-01-10T10:00:00Z"}
                })
            ),
            gitlab_job(
                3,
                json!({
                    "created_at": "2026-01-10T09:00:00Z",
                    "started_at": "2026-01-10T11:01:00Z",
                    "queued_duration": 60,
                    "pipeline": {"id": 99, "created_at": "2026-01-10T10:00:00Z"}
                })
            ),
            gitlab_job(
                4,
                json!({"ref": null, "pipeline": {"id": 99, "ref": "pipeline-ref"}})
            ),
            gitlab_job(5, json!({"ref": null, "pipeline": {"id": 99}}))
        ])
        .to_string();
        let (base, server) = serve(vec![
            (200, vec![], "[]".into()),
            (200, vec![], jobs_body),
            (200, vec![], "[]".into()),
        ]);
        let mut p = gitlab_poller(
            gitlab_target(&base, &["group/app"]),
            "t",
            "http://127.0.0.1:1",
        );
        p.poll_targets();
        p.poll_github();
        let state = p.state.lock().unwrap();
        let by_id: HashMap<u64, &Job> = state.jobs["group/app"].iter().map(|j| (j.id, j)).collect();
        assert_eq!(
            by_id[&1].created_at,
            parse_time("2026-01-10T11:00:17.500Z"),
            "started_at minus queued_duration seconds when created_at is absent"
        );
        assert_eq!(
            by_id[&2].created_at,
            parse_time("2026-01-10T10:00:00Z"),
            "the pipeline's when it never started"
        );
        assert_eq!(
            by_id[&3].created_at,
            parse_time("2026-01-10T09:00:00Z"),
            "GitLab's own created_at wins over both"
        );
        assert_eq!(
            by_id[&4].branch, "pipeline-ref",
            "the pipeline's ref when the job has none"
        );
        assert_eq!(by_id[&5].branch, "");
        drop(state);
        server.join().unwrap();
    }

    #[test]
    fn a_runner_queue_gitlab_job_gets_the_same_fallbacks() {
        let runners = json!([{"id": 3, "description": "linux-3", "online": true}]).to_string();
        let running = json!([gitlab_job(
            5,
            json!({
                "project": {"path_with_namespace": "group/app"},
                "created_at": null,
                "started_at": "2026-01-10T11:01:00Z",
                "queued_duration": 10,
                "ref": null,
                "pipeline": {"id": 99, "ref": "pipeline-ref", "created_at": "2026-01-10T10:00:00Z"}
            })
        )])
        .to_string();
        let (base, server) = serve(vec![(200, vec![], runners), (200, vec![], running)]);
        let mut t = gitlab_target(&base, &[]);
        t.instance = true;
        let mut p = gitlab_poller(t, "t", "http://127.0.0.1:1");
        p.poll_targets();
        p.poll_github();
        let state = p.state.lock().unwrap();
        let job = state.jobs["group/app"].first().unwrap();
        assert_eq!(
            job.created_at,
            parse_time("2026-01-10T11:00:50Z"),
            "started_at minus the queue wait"
        );
        assert_eq!(
            job.branch, "pipeline-ref",
            "the pipeline's ref when the job has none"
        );
        drop(state);
        server.join().unwrap();
    }

    #[test]
    fn gitlab_job_details_fill_sha_title_actor_and_author() {
        let jobs_body = json!([
            gitlab_job(1, json!({
                "ref": "main",
                "commit": {"id": "abc123", "title": "Fix the widget", "message": "Fix the widget"},
                "user": {"username": "dev", "bot": false}
            })),
            gitlab_job(2, json!({
                "ref": "main", "created_at": "2026-01-10T11:02:00Z",
                "commit": {"id": "def456", "title": "Bump deps", "message": "Bump deps"},
                "user": {"username": "renovate", "bot": true}
            })),
            gitlab_job(3, json!({
                "ref": "claude/fix-x", "created_at": "2026-01-10T11:03:00Z",
                "commit": {"id": "fed789", "title": "Agent fix", "message": "Agent fix"},
                "user": {"username": "nir", "bot": false}
            })),
            gitlab_job(4, json!({
                "ref": "main", "created_at": "2026-01-10T11:04:00Z",
                "pipeline": {"id": 99, "sha": "pipeline-sha"}
            }))
        ])
        .to_string();
        let (base, server) = serve(vec![
            (200, vec![], "[]".into()),
            (200, vec![], jobs_body),
            (200, vec![], "[]".into()),
        ]);
        let mut p = gitlab_poller(
            gitlab_target(&base, &["group/app"]),
            "t",
            "http://127.0.0.1:1",
        );
        p.poll_targets();
        p.poll_github();
        let state = p.state.lock().unwrap();
        let by_id: HashMap<u64, &Job> = state.jobs["group/app"].iter().map(|j| (j.id, j)).collect();
        let human = by_id[&1];
        assert_eq!(human.sha.as_deref(), Some("abc123"), "the commit's id");
        assert_eq!(
            human.title, "Fix the widget",
            "the commit's title, not the ref"
        );
        assert_eq!(
            human.actor.as_deref(),
            Some("dev"),
            "the user who started it"
        );
        assert_eq!(human.author.kind, crate::authors::AuthorKind::Human);
        assert_eq!(human.author.name, "dev");
        assert_eq!(human.author.login, "dev");
        let bot = by_id[&2];
        assert_eq!(bot.actor.as_deref(), Some("renovate"));
        assert_eq!(bot.author.kind, crate::authors::AuthorKind::Bot);
        assert_eq!(
            bot.author.name, "Renovate",
            "user.bot is a bot, named by the shared table"
        );
        let agent = by_id[&3];
        assert_eq!(agent.author.kind, crate::authors::AuthorKind::Agent);
        assert_eq!(
            agent.author.name, "Claude",
            "a claude/ branch is Claude, even under a person's login"
        );
        assert_eq!(agent.author.login, "nir");
        let from_pipeline = by_id[&4];
        assert_eq!(
            from_pipeline.sha.as_deref(),
            Some("pipeline-sha"),
            "the pipeline's sha when there is no commit"
        );
        assert_eq!(
            from_pipeline.title, "main",
            "the ref when there is no commit"
        );
        assert_eq!(from_pipeline.actor, None);
        drop(state);
        server.join().unwrap();
    }

    #[test]
    fn a_gitlab_job_without_commit_or_user_keeps_the_ref_and_branch_author() {
        let jobs_body = json!([gitlab_job(1, json!({"ref": "feature/x"}))]).to_string();
        let (base, server) = serve(vec![(200, vec![], "[]".into()), (200, vec![], jobs_body)]);
        let mut p = gitlab_poller(
            gitlab_target(&base, &["group/app"]),
            "t",
            "http://127.0.0.1:1",
        );
        p.poll_targets();
        p.poll_github();
        let state = p.state.lock().unwrap();
        let j = &state.jobs["group/app"][0];
        assert_eq!(j.title, "feature/x");
        assert_eq!(j.sha, None);
        assert_eq!(j.actor, None);
        assert_eq!(j.author.kind, crate::authors::AuthorKind::Human);
        assert_eq!(j.author.name, "someone", "from the branch alone");
        assert_eq!(j.author.login, "");
        drop(state);
        server.join().unwrap();
    }

    #[test]
    fn gitlab_finished_jobs_and_merge_requests() {
        let jobs_body = json!([
            gitlab_job(
                1,
                json!({"status": "success", "created_at": "2026-01-10T11:00:00Z",
                "finished_at": "2026-01-10T11:10:00Z"})
            ),
            gitlab_job(
                2,
                json!({"status": "failed", "created_at": "2026-01-10T10:00:00Z"})
            ),
            gitlab_job(
                3,
                json!({"status": "canceled", "created_at": "2026-01-10T09:00:00Z"})
            ),
            gitlab_job(
                4,
                json!({"status": "skipped", "created_at": "2026-01-10T08:00:00Z"})
            ),
            gitlab_job(
                5,
                json!({"status": "manual", "created_at": "2026-01-10T07:00:00Z",
                "started_at": null})
            ),
            gitlab_job(
                6,
                json!({"ref": "refs/merge-requests/7/merge",
                "created_at": "2026-01-10T12:00:00Z"})
            ),
            gitlab_job(
                1,
                json!({"name": "again", "created_at": "2026-01-10T13:00:00Z"})
            ),
        ])
        .to_string();
        let (base, server) = serve(vec![
            (200, vec![], "[]".into()),
            (200, vec![], jobs_body),
            (200, vec![], "[]".into()),
        ]);
        let mut p = gitlab_poller(
            gitlab_target(&base, &["group/app"]),
            "t",
            "http://127.0.0.1:1",
        );
        p.poll_targets();
        p.poll_github();
        let state = p.state.lock().unwrap();
        let jobs = &state.jobs["group/app"];
        assert_eq!(
            jobs.iter().map(|j| j.id).collect::<Vec<_>>(),
            vec![6, 1, 2, 3, 4, 5],
            "de-duplicated by id, newest first"
        );
        let by_id: HashMap<u64, &Job> = jobs.iter().map(|j| (j.id, j)).collect();
        let brief = |id: u64| (by_id[&id].status.as_str(), by_id[&id].conclusion.as_deref());
        assert_eq!(
            by_id[&1].name, "job-1",
            "the first answer for an id is kept"
        );
        assert_eq!(brief(1), ("completed", Some("success")));
        assert_eq!(brief(2), ("completed", Some("failure")));
        assert_eq!(brief(3), ("completed", Some("cancelled")));
        assert_eq!(brief(4), ("completed", Some("skipped")));
        assert_eq!(
            brief(5),
            ("manual", None),
            "another status stays as GitLab wrote it"
        );
        assert_eq!(by_id[&1].completed_at, parse_time("2026-01-10T11:10:00Z"));
        assert_eq!(by_id[&6].pr, Some(7));
        drop(state);
        server.join().unwrap();
    }

    #[test]
    fn gitlab_without_a_token_says_so() {
        let mut p = gitlab_poller(
            gitlab_target("http://127.0.0.1:1", &["group/app"]),
            "",
            "http://127.0.0.1:1",
        );
        p.poll_targets();
        let state = p.state.lock().unwrap();
        let t = &state.targets[0];
        assert!(!t.ok);
        assert!(
            t.error
                .as_deref()
                .unwrap_or_default()
                .contains("GITLAB_TOKEN"),
            "{:?}",
            t.error
        );
    }

    #[test]
    fn a_gitlab_401_says_to_check_the_token() {
        let (base, server) = serve(vec![(401, vec![], "{}".into())]);
        let mut p = gitlab_poller(
            gitlab_target(&base, &["group/app"]),
            "bad",
            "http://127.0.0.1:1",
        );
        p.poll_targets();
        let state = p.state.lock().unwrap();
        let error = state.targets[0].error.clone().unwrap_or_default();
        assert!(error.contains("check GITLAB_TOKEN"), "{error}");
        drop(state);
        server.join().unwrap();
    }

    #[test]
    fn gitlab_repos_never_reach_github() {
        let gl_jobs = json!([gitlab_job(7, json!({}))]).to_string();
        let (gl, gl_server) = serve(vec![(200, vec![], "[]".into()), (200, vec![], gl_jobs)]);
        let (gh, gh_server) = serve_for(
            vec![(200, vec![], "{}".into())],
            std::time::Duration::from_millis(300),
        );
        let mut p = gitlab_poller(gitlab_target(&gl, &["group/app"]), "t", &gh);
        p.poll_targets();
        p.poll_github();
        let gl_seen = gl_server.join().unwrap();
        assert_eq!(gl_seen.len(), 2, "the runners and the jobs were asked for");
        assert!(
            gl_seen[1].starts_with("GET /api/v4/projects/group%2Fapp/jobs?per_page=100 "),
            "{}",
            gl_seen[1]
        );
        let gh_seen = gh_server.join().unwrap();
        assert!(
            gh_seen.is_empty(),
            "no GitHub request for a GitLab repo: {gh_seen:?}"
        );
        let state = p.state.lock().unwrap();
        assert!(
            state.repos.iter().any(|r| r.full() == "group/app"),
            "still shown"
        );
        assert_eq!(
            state.jobs["group/app"].len(),
            1,
            "GitLab's own jobs are kept"
        );
    }

    #[test]
    fn an_online_runners_running_job_shows_up() {
        let runners = json!([{"id": 3, "description": "linux-3", "online": true}]).to_string();
        let running = json!([gitlab_job(
            5,
            json!({
                "project": {"path_with_namespace": "group/app"},
                "ref": "refs/merge-requests/12/head",
                "commit": {"id": "abc123", "title": "Fix it", "message": "Fix it"},
                "user": {"username": "dev", "bot": false}
            })
        )])
        .to_string();
        let (base, server) = serve(vec![
            (200, vec![], runners),
            (200, vec![], "[]".into()), // the project's jobs
            (200, vec![], running),
        ]);
        let mut p = gitlab_poller(
            gitlab_target(&base, &["group/app"]),
            "gl-token",
            "http://127.0.0.1:1",
        );
        p.poll_targets();
        p.poll_github();
        {
            let state = p.state.lock().unwrap();
            let t = &state.targets[0];
            assert!(t.ok);
            assert_eq!(t.error, None);
            let all: Vec<&Job> = state.jobs.values().flatten().collect();
            assert_eq!(all.len(), 1);
            let j = all[0];
            assert_eq!(j.id, 5);
            assert_eq!(
                j.runner.as_deref(),
                Some("linux-3"),
                "the runner's description"
            );
            assert_eq!(j.status, "in_progress");
            assert_eq!(j.conclusion, None);
            assert_eq!(j.target_id, "g1");
            assert_eq!(j.label, "gl-runner");
            assert_eq!(j.run_id, 99, "the pipeline id");
            assert_eq!(j.workflow, "test", "the stage");
            assert_eq!(j.pr, Some(12), "a merge-request ref names its PR");
            assert_eq!(j.sha.as_deref(), Some("abc123"), "the commit");
            assert_eq!(j.actor.as_deref(), Some("dev"));
            assert_eq!(j.title, "Fix it");
            assert_eq!(j.started_at, parse_time("2026-01-10T11:01:00Z"));
            assert_eq!(j.completed_at, None);
            assert_eq!(j.url, "https://gitlab.com/group/app/-/jobs/5");
        }
        let seen = server.join().unwrap();
        assert_eq!(seen.len(), 3);
        assert!(
            seen[2].starts_with("GET /api/v4/runners/3/jobs?status=running&per_page=100 "),
            "{}",
            seen[2]
        );
        assert!(
            seen[2].to_lowercase().contains("private-token: gl-token"),
            "{}",
            seen[2]
        );
    }

    #[test]
    fn offline_runners_are_not_asked_and_at_most_twenty_online_ones_are() {
        let mut runners: Vec<Value> = (1..=25)
            .map(|i| json!({"id": i, "description": format!("r-{i}"), "online": true}))
            .collect();
        runners.push(
            json!({"id": 99, "description": "sleeping", "online": false, "status": "offline"}),
        );
        let mut answers: Vec<Answer> = vec![(200, vec![], json!(runners).to_string())];
        for _ in 0..25 {
            answers.push((200, vec![], "[]".into()));
        }
        let (base, server) = serve_for(answers, std::time::Duration::from_millis(500));
        let mut t = gitlab_target(&base, &[]);
        t.instance = true;
        let mut p = gitlab_poller(t, "t", "http://127.0.0.1:1");
        p.poll_targets();
        let seen = server.join().unwrap();
        assert_eq!(
            seen.len(),
            21,
            "the instance's runners, then 20 of the 25 online ones"
        );
        assert!(
            !seen
                .iter()
                .any(|s| s.starts_with("GET /api/v4/runners/99/jobs")),
            "an offline runner is not asked"
        );
    }

    #[test]
    fn a_job_listed_by_a_project_and_its_runner_appears_once() {
        let runners = json!([{"id": 4, "description": "linux-4", "online": true}]).to_string();
        let project_jobs = json!([gitlab_job(
            7,
            json!({"name": "from-project", "project": {"path_with_namespace": "group/app"}})
        )])
        .to_string();
        let runner_jobs = json!([gitlab_job(
            7,
            json!({"name": "from-runner", "project": {"path_with_namespace": "group/app"}})
        )])
        .to_string();
        let (base, server) = serve(vec![
            (200, vec![], runners),
            (200, vec![], project_jobs),
            (200, vec![], runner_jobs),
        ]);
        let mut p = gitlab_poller(
            gitlab_target(&base, &["group/app"]),
            "t",
            "http://127.0.0.1:1",
        );
        p.poll_targets();
        p.poll_github();
        let state = p.state.lock().unwrap();
        let copies: Vec<&Job> = state
            .jobs
            .values()
            .flatten()
            .filter(|j| j.id == 7)
            .collect();
        assert_eq!(copies.len(), 1, "once");
        assert_eq!(copies[0].name, "from-project", "the project's copy first");
        drop(state);
        server.join().unwrap();
    }

    #[test]
    fn a_failing_runner_call_keeps_the_others() {
        let runners = json!([
            {"id": 1, "description": "a", "online": true},
            {"id": 2, "description": "b", "online": true}
        ])
        .to_string();
        let running = json!([gitlab_job(
            9,
            json!({"project": {"path_with_namespace": "group/app"}})
        )])
        .to_string();
        let (base, server) = serve(vec![
            (200, vec![], runners),
            (500, vec![], "{}".into()),
            (200, vec![], running),
        ]);
        let mut t = gitlab_target(&base, &[]);
        t.instance = true;
        let mut p = gitlab_poller(t, "t", "http://127.0.0.1:1");
        p.poll_targets();
        p.poll_github();
        let state = p.state.lock().unwrap();
        let target = &state.targets[0];
        assert!(target.ok, "one runner's failure is a warning");
        assert!(
            target
                .error
                .as_deref()
                .unwrap_or_default()
                .contains("runner 1"),
            "{:?}",
            target.error
        );
        assert_eq!(
            state
                .jobs
                .values()
                .flatten()
                .map(|j| j.id)
                .collect::<Vec<_>>(),
            vec![9],
            "the other runner's job is kept"
        );
        drop(state);
        server.join().unwrap();
    }

    #[test]
    fn a_runner_401_says_to_check_the_token() {
        let runners = json!([{"id": 2, "description": "b", "online": true}]).to_string();
        let (base, server) = serve(vec![(200, vec![], runners), (401, vec![], "{}".into())]);
        let mut t = gitlab_target(&base, &[]);
        t.instance = true;
        let mut p = gitlab_poller(t, "bad", "http://127.0.0.1:1");
        p.poll_targets();
        let state = p.state.lock().unwrap();
        let target = &state.targets[0];
        assert!(
            target.ok,
            "a runner's failure is a warning, not the target's"
        );
        let error = target.error.clone().unwrap_or_default();
        assert!(error.contains("runner 2"), "{error}");
        assert!(error.contains("check GITLAB_TOKEN"), "{error}");
        drop(state);
        server.join().unwrap();
    }
}
