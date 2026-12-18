//! What `pitwall` can tell and do, shared by the command line and the MCP server. Each
//! question returns plain JSON (the CLI's `--json`, the MCP tools' results); the CLI draws
//! its tables from the same values, so the two never disagree.

use crate::audit;
use pitwall_core::authors::AuthorKind;
use pitwall_core::config::{self, valid_repo, Config};
use pitwall_core::eta::{self, Range};
use pitwall_core::model::Basis;
use pitwall_core::model::{self, JobView, Kind, Model};
use pitwall_core::poller::{HistoryRecord, Poller, Settings, State};
use pitwall_core::{demo, gh, logs, now_ms, repos};
use serde_json::{json, Value};
use std::collections::{BTreeMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

/// The window the metrics in `status` cover, like the dashboard's default.
pub const WINDOW_MS: i64 = 6 * 3_600_000;

/// How long a question waits for the first answer from the targets and GitHub.
const FIRST_POLL: Duration = Duration::from_secs(45);

pub const DEMO_REFUSAL: &str = "This is the demo: nothing is changed.";

/// Where the answers come from: the demo's fictional data, or your targets.
pub struct Pitwall {
    demo: bool,
    config: Config,
    history: Vec<HistoryRecord>,
    state: Arc<Mutex<State>>,
    /// One-shot mode (the CLI): polled once, on the first question.
    poller: Option<Poller>,
    /// Background mode (the MCP server): a thread keeps polling; set this to ask again now.
    refresh: Option<Arc<AtomicBool>>,
    /// After a change, answers wait for a poll newer than this, so they show the change.
    fresher_than: Option<i64>,
    /// Where applied changes are recorded (audit.jsonl), or None in the demo.
    audit: Option<std::path::PathBuf>,
    /// Where import/export read and write: config.json, and history.jsonl and health.jsonl
    /// beside it (history follows --history when given).
    sync: SyncFiles,
}

/// One look at everything: the poller's state and the dashboard model built from it.
pub struct Snapshot {
    pub now: i64,
    pub state: State,
    pub model: Model,
}

impl Pitwall {
    pub fn demo() -> Self {
        Pitwall {
            demo: true,
            config: Config::default(),
            history: demo::history(now_ms()),
            state: Arc::new(Mutex::new(State::default())),
            poller: None,
            refresh: None,
            fresher_than: None,
            audit: None,
            sync: SyncFiles::resolve(None, None),
        }
    }

    pub fn live(config: Config, history: Vec<HistoryRecord>) -> Self {
        let poller = Poller::new(config.clone(), Settings::default());
        Pitwall {
            demo: false,
            config,
            history,
            state: poller.state.clone(),
            poller: Some(poller),
            refresh: None,
            fresher_than: None,
            audit: None,
            sync: SyncFiles::resolve(None, None),
        }
    }

    /// Record applied changes in this audit log (audit.jsonl beside config.json).
    pub fn with_audit(mut self, path: std::path::PathBuf) -> Self {
        self.audit = Some(path);
        self
    }

    /// The files import/export work on, as the command line resolved them (--config, --history).
    pub fn with_sync(mut self, files: SyncFiles) -> Self {
        self.sync = files;
        self
    }

    pub fn sync(&self) -> &SyncFiles {
        &self.sync
    }

    /// Where the audit log is: the path set with with_audit, else audit.jsonl beside the
    /// config file (the same place `pitwall audit` reads when it isn't given --config).
    pub fn audit_path(&self) -> PathBuf {
        self.audit
            .clone()
            .unwrap_or_else(|| audit::beside(&self.sync.config))
    }

    pub fn is_demo(&self) -> bool {
        self.demo
    }

    /// Keep polling on a background thread, so answers are quick and current.
    pub fn in_background(mut self) -> Self {
        if let Some(p) = self.poller.take() {
            let refresh = Arc::new(AtomicBool::new(false));
            self.state = p.spawn(refresh.clone());
            self.refresh = Some(refresh);
        }
        self
    }

    /// Every target and GitHub have answered, since `since` when given.
    fn loaded(s: &State, since: Option<i64>) -> bool {
        let fresh = |at: Option<i64>| at.is_some_and(|t| since.is_none_or(|n| t >= n));
        s.targets.iter().all(|t| fresh(t.checked_at))
            && (fresh(s.github.checked_at) || (s.repos.is_empty() && !s.targets.is_empty()))
    }

    pub fn snapshot(&mut self) -> Snapshot {
        let now = now_ms();
        if self.demo {
            let state = demo::state(now);
            let model = model::build(&state, now, WINDOW_MS, &self.history);
            return Snapshot { now, state, model };
        }
        if let Some(p) = self.poller.as_mut() {
            if !Self::loaded(&p.state.lock().unwrap(), None) {
                p.poll_targets();
                p.poll_github();
            }
        } else {
            let started = Instant::now();
            while !Self::loaded(&self.state.lock().unwrap(), self.fresher_than)
                && started.elapsed() < FIRST_POLL
            {
                std::thread::sleep(Duration::from_millis(100));
            }
            self.fresher_than = None;
        }
        let state = self.state.lock().unwrap().clone();
        let model = model::build(&state, now, WINDOW_MS, &self.history);
        Snapshot { now, state, model }
    }

    /// After a change: poll again now (background mode) or on the next question (one-shot).
    fn stale(&mut self) {
        if let Some(r) = &self.refresh {
            self.fresher_than = Some(now_ms());
            r.store(true, Ordering::Relaxed);
        } else if let Some(p) = self.poller.as_mut() {
            p.state.lock().unwrap().github.checked_at = None;
            for t in &mut p.state.lock().unwrap().targets {
                t.checked_at = None;
            }
        }
    }
}

// ---------------------------------------------------------------------------------------
// Reading

pub use pitwall_core::format::iso;

fn time(ms: Option<i64>) -> Value {
    ms.map_or(Value::Null, |t| iso(t).into())
}

fn secs(ms: Option<f64>) -> Value {
    ms.filter(|m| m.is_finite())
        .map_or(Value::Null, |m| ((m / 1000.0).round() as i64).into())
}

fn ratio(x: Option<f64>) -> Value {
    x.filter(|x| x.is_finite())
        // + 0.0 turns -0 into 0, so nothing prints as "-0%".
        .map_or(Value::Null, |x| {
            ((x * 1000.0).round() / 1000.0 + 0.0).into()
        })
}

fn kind_name(k: Kind) -> &'static str {
    match k {
        Kind::Running => "running",
        Kind::Queued => "queued",
        Kind::Success => "passed",
        Kind::Failure => "failed",
        Kind::Cancelled => "cancelled",
        Kind::Skipped => "skipped",
    }
}

fn all_jobs(state: &State) -> Vec<JobView> {
    state
        .jobs
        .iter()
        .flat_map(|(full, js)| model::views(full, js))
        .collect()
}

/// One job, as every answer shows it.
pub fn job_json(j: &JobView, now: i64) -> Value {
    let job = &j.job;
    let (step, failed_step) = match j.steps() {
        Some((_, _, cur, failed)) => (cur.map(String::from), failed.map(String::from)),
        None => (None, None),
    };
    let elapsed = match j.kind {
        Kind::Running => job.started_at.map(|s| (now - s) as f64),
        _ => j.run_ms().map(|m| m as f64),
    };
    let waited = match j.kind {
        Kind::Queued => job.created_at.map(|c| (now - c) as f64),
        _ => j.wait_ms().map(|m| m as f64),
    };
    json!({
        "id": job.id,
        "runId": job.run_id,
        "repo": j.repo_full,
        "workflow": job.workflow,
        "name": job.name,
        "status": kind_name(j.kind),
        "title": job.title,
        "branch": job.branch,
        "pr": job.pr,
        "event": job.event,
        "actor": job.actor,
        // A person, a bot or an AI agent, and which: { kind, name, login }.
        "author": job.author,
        "attempt": job.attempt,
        "target": job.target_id,
        "runner": job.runner,
        "createdAt": time(job.created_at),
        "startedAt": time(job.started_at),
        "completedAt": time(job.completed_at),
        "waitedSeconds": secs(waited),
        "ranSeconds": secs(elapsed),
        "currentStep": step,
        "failedStep": failed_step,
        "url": job.url,
    })
}

/// Everything at a glance: targets, bays, queue, GitHub, and the last six hours.
pub fn status(s: &Snapshot, demo: bool) -> Value {
    let m = &s.model;
    let targets: Vec<Value> = m
        .targets
        .iter()
        .map(|t| {
            let ready = t.target.nodes.iter().filter(|n| n.ready).count();
            json!({
                "id": t.target.id,
                "name": t.target.name,
                "label": t.target.label,
                "ok": t.target.ok,
                "error": t.target.error,
                "host": t.target.host,
                "checkedAt": time(t.target.checked_at),
                "nodes": t.target.nodes.len(),
                "nodesReady": ready,
                "bays": t.slots,
                "busy": t.running_count,
                "queued": t.queue.len(),
                "repos": t.target.repos.len(),
            })
        })
        .collect();
    // Repos whose latest finished job failed: what usually needs a look first.
    let failing: Vec<Value> = m
        .active_repos
        .iter()
        .chain(&m.quiet_repos)
        .filter_map(|r| {
            let last = r.last.as_ref()?;
            (last.kind == Kind::Failure).then(|| {
                json!({ "repo": format!("{}/{}", r.owner, r.name), "job": last.job.name,
                        "jobId": last.job.id, "url": last.job.url })
            })
        })
        .collect();
    json!({
        "demo": demo,
        "at": iso(s.now),
        "targets": targets,
        "github": {
            "ok": s.state.github.ok,
            "error": s.state.github.error,
            "warning": s.state.github.warning,
            "checkedAt": time(s.state.github.checked_at),
            "rateRemaining": s.state.github.rate_remaining,
        },
        "running": m.running_count,
        "queued": m.queue_count,
        "bays": m.total_slots,
        "staleJobs": m.stale_jobs,
        "failingRepos": failing,
        "last6h": {
            "jobs": m.metrics.jobs,
            "failed": m.metrics.failed,
            "passRate": ratio(m.metrics.pass_rate),
            "waitP50Seconds": secs(m.metrics.wait_p50),
            "waitP90Seconds": secs(m.metrics.wait_p90),
            "runP50Seconds": secs(m.metrics.run_p50),
            "busy": ratio(Some(m.metrics.busy)),
        },
    })
}

/// Waiting jobs, oldest first, with when each should start.
pub fn queue(s: &Snapshot) -> Value {
    let now = s.now as f64;
    let jobs: Vec<Value> = s
        .model
        .targets
        .iter()
        .flat_map(|t| t.queue.iter().map(move |q| (t, q)))
        .map(|(t, q)| {
            let mut v = job_json(&q.job, s.now);
            v["targetName"] = t.target.name.clone().into();
            v["startsInSeconds"] = secs(Some((q.starts_at - now).max(0.0)));
            v["startsInRangeSeconds"] = json!([
                secs(Some((q.starts_low - now).max(0.0))),
                secs(Some((q.starts_high - now).max(0.0)))
            ]);
            v["expectedRunSeconds"] = secs(Some(q.run_ms));
            v
        })
        .collect();
    json!({ "queued": jobs.len(), "jobs": jobs })
}

/// A range of absolute times as seconds from now: [typical, quick, slow].
fn from_now(r: Range, now: i64) -> Value {
    let r = r.from_now(now);
    json!({ "typical": secs(Some(r.mid)), "low": secs(Some(r.low)), "high": secs(Some(r.high)) })
}

/// How long a push to `repo` made now would wait for runners and run.
pub fn eta(s: &Snapshot, repo: &str, event: Option<&str>) -> Result<Value, String> {
    let e = eta::estimate(&s.state, &s.model, s.now, repo, event)?;
    let dur = |r: Range| json!({ "typical": secs(Some(r.mid)), "low": secs(Some(r.low)), "high": secs(Some(r.high)) });
    let jobs: Vec<Value> = e
        .jobs
        .iter()
        .map(|j| {
            json!({
                "name": j.name,
                "workflow": j.workflow,
                "target": j.target_id,
                "startsInSeconds": from_now(j.starts, s.now),
                "runSeconds": dur(j.run),
                "doneInSeconds": from_now(j.ends, s.now),
                "basedOn": match j.basis {
                    Basis::Job => "this job's past runs",
                    Basis::Repo => "the repo's other jobs",
                    Basis::Guess => "nothing on record (a 10-minute guess)",
                },
                "runsOnRecord": j.runs_on_record,
            })
        })
        .collect();
    let next_free = e.next_free.as_ref().map(|b| {
        json!({
            "target": b.target_id,
            "node": b.node,
            "bay": b.bay,
            "repo": b.repo,
            "job": b.job,
            "freeInSeconds": secs(Some((b.free_at - s.now as f64).max(0.0))),
        })
    });
    let runs: Vec<Value> = e
        .from_runs
        .iter()
        .map(|(w, id, branch)| json!({ "workflow": w, "runId": id, "branch": branch }))
        .collect();
    Ok(json!({
        "repo": e.repo,
        "at": iso(s.now),
        "summary": e.summary(),
        "verdict": e.verdict.name(),
        "event": e.event,
        "jobsFrom": runs,
        "jobsAhead": e.ahead,
        "bays": e.bays,
        "busy": e.busy,
        "waitSeconds": from_now(e.first_start, s.now),
        "allStartedInSeconds": from_now(e.all_started, s.now),
        "runSeconds": dur(e.longest_run()),
        "doneInSeconds": from_now(e.done, s.now),
        "nextFreeBay": next_free,
        "jobs": jobs,
    }))
}

pub const JOB_FILTERS: [&str; 7] = [
    "all",
    "active",
    "running",
    "queued",
    "failed",
    "passed",
    "cancelled",
];

/// Whose jobs `jobs` can list.
pub const AUTHOR_FILTERS: [&str; 4] = ["all", "human", "bot", "agent"];

/// Recent jobs, active ones first, then newest first.
pub fn jobs(
    s: &Snapshot,
    filter: &str,
    repo: Option<&str>,
    author: Option<&str>,
    limit: usize,
) -> Result<Value, String> {
    if !JOB_FILTERS.contains(&filter) {
        return Err(format!(
            "Unknown status {filter:?}: use one of {}.",
            JOB_FILTERS.join(", ")
        ));
    }
    let author = match author.filter(|a| *a != "all") {
        None => None,
        Some(a) => Some(AuthorKind::parse(a).ok_or(format!(
            "Unknown author {a:?}: use one of {}.",
            AUTHOR_FILTERS.join(", ")
        ))?),
    };
    let repo = repo.map(str::to_lowercase);
    let mut all: Vec<JobView> = all_jobs(&s.state)
        .into_iter()
        .filter(|j| match filter {
            "all" => true,
            "active" => matches!(j.kind, Kind::Running | Kind::Queued),
            f => kind_name(j.kind) == f,
        })
        .filter(|j| author.is_none_or(|a| j.job.author.kind == a))
        .filter(|j| {
            repo.as_deref().is_none_or(|r| {
                let full = j.repo_full.to_lowercase();
                full == r || j.repo.to_lowercase() == r
            })
        })
        .collect();
    let rank = |k: Kind| match k {
        Kind::Running => 0,
        Kind::Queued => 1,
        _ => 2,
    };
    all.sort_by_key(|j| {
        (
            rank(j.kind),
            std::cmp::Reverse(j.job.started_at.or(j.job.created_at)),
        )
    });
    let total = all.len();
    let jobs: Vec<Value> = all.iter().take(limit).map(|j| job_json(j, s.now)).collect();
    Ok(json!({ "total": total, "shown": jobs.len(), "jobs": jobs }))
}

fn pct(used: Option<f64>, total: f64) -> Value {
    ratio(used.filter(|_| total > 0.0).map(|u| u / total))
}

/// Each target's nodes and their bays: what runs where.
pub fn runners(s: &Snapshot) -> Value {
    let targets: Vec<Value> = s
        .model
        .targets
        .iter()
        .map(|t| {
            let bay = |b: &model::Bay| {
                if b.idle() {
                    return json!({ "busy": false });
                }
                json!({
                    "busy": true,
                    "repo": b.job.as_ref().map(|j| j.repo_full.clone()).or(b.repo.clone()),
                    "job": b.job.as_ref().map(|j| j.job.name.clone()),
                    "jobId": b.job.as_ref().map(|j| j.job.id),
                    "pod": b.pod.as_ref().map(|p| p.name.clone()),
                    "phase": b.pod.as_ref().map(|p| p.phase.clone()),
                    "since": time(b.since),
                    "ranSeconds": secs(b.since.map(|t| (s.now - t) as f64)),
                    "expectedRunSeconds": secs(b.expected),
                })
            };
            let nodes: Vec<Value> = t
                .nodes
                .iter()
                .map(|n| {
                    json!({
                        "name": n.node.name,
                        "ready": n.node.ready,
                        "schedulable": n.node.schedulable,
                        "control": n.node.control,
                        "arch": n.node.arch,
                        "cpuUse": pct(n.node.usage.as_ref().map(|u| u.cpu_m), n.node.cpu_m),
                        "memUse": pct(n.node.usage.as_ref().map(|u| u.mem), n.node.mem),
                        "bays": n.slots.max(n.bays.len()),
                        "busy": n.busy,
                        "runners": n.bays.iter().map(bay).collect::<Vec<_>>(),
                    })
                })
                .collect();
            json!({
                "target": t.target.id,
                "name": t.target.name,
                "ok": t.target.ok,
                "error": t.target.error,
                "bays": t.slots,
                "busy": t.running_count,
                "nodes": nodes,
                "unscheduled": t.waiting.iter().map(bay).collect::<Vec<_>>(),
            })
        })
        .collect();
    json!({ "targets": targets })
}

/// The target views a command answers about: all, or the one named by id or name. An unknown
/// one is an error listing what there is.
fn pick_targets<'a>(
    s: &'a Snapshot,
    target: Option<&str>,
) -> Result<Vec<&'a model::TargetView>, String> {
    let views: Vec<&model::TargetView> = match target {
        None => s.model.targets.iter().collect(),
        Some(t) => s
            .model
            .targets
            .iter()
            .filter(|v| v.target.id == t || v.target.name == t)
            .collect(),
    };
    if target.is_some() && views.is_empty() {
        let known: Vec<String> = s
            .model
            .targets
            .iter()
            .map(|v| format!("{} ({})", v.target.id, v.target.name))
            .collect();
        return Err(format!(
            "No target {:?}. Known targets: {}.",
            target.unwrap_or_default(),
            if known.is_empty() {
                "none".to_string()
            } else {
                known.join(", ")
            }
        ));
    }
    Ok(views)
}

/// One graph of every runner Pitwall knows about, across all its sources (ARC over SSH, plain
/// GitHub runners, this machine): each target, its nodes and their bays, and the job or runner
/// pod on each bay. `target` limits it to one (by id or name); an unknown one is an error
/// listing what there is.
pub fn graph(s: &Snapshot, target: Option<&str>) -> Result<Value, String> {
    let targets: Vec<Value> = pick_targets(s, target)?
        .into_iter()
        .map(graph_target)
        .collect();
    Ok(json!({ "v": 1, "at": s.now, "targets": targets }))
}

/// The most extra bays a what-if takes.
pub const MAX_ADD_BAYS: usize = 64;

/// Each target's queue now, and replayed with `add_bays` more free bays: per target the wait
/// p50/p90, when the last job starts and the queue is done, and each waiting job's start
/// range in both cases. `target` limits it to one (by id or name); an unknown one is an error
/// listing what there is.
pub fn predict(s: &Snapshot, add_bays: usize, target: Option<&str>) -> Result<Value, String> {
    if add_bays > MAX_ADD_BAYS {
        return Err(format!(
            "--add-bays takes 0 to {MAX_ADD_BAYS} bays, not {add_bays}."
        ));
    }
    let times = &s.model.times;
    let now = |x: Option<f64>| x.map(|t| (t - s.now as f64).max(0.0));
    let summary = |w: &model::WhatIf| {
        json!({
            "waitP50Seconds": secs(w.wait_p50),
            "waitP90Seconds": secs(w.wait_p90),
            "lastStartSeconds": secs(now(w.last_start)),
            "lastFinishSeconds": secs(now(w.last_finish)),
        })
    };
    let targets: Vec<Value> = pick_targets(s, target)?
        .into_iter()
        .map(|t| {
            let current = model::what_if(t, 0, times, s.now);
            let more = model::what_if(t, add_bays, times, s.now);
            let jobs: Vec<Value> = current
                .waits
                .iter()
                .zip(&more.waits)
                .map(|(a, b)| {
                    let range = |p: &model::Predict| {
                        from_now(
                            Range {
                                mid: p.starts_at,
                                low: p.starts_low,
                                high: p.starts_high,
                            },
                            s.now,
                        )
                    };
                    json!({
                        "id": a.id,
                        "repo": a.repo,
                        "name": a.name,
                        "startsInSeconds": range(a),
                        "whatIfStartsInSeconds": range(b),
                    })
                })
                .collect();
            json!({
                "id": t.target.id,
                "name": t.target.name,
                "ok": t.target.ok,
                "error": t.target.error,
                "slots": t.slots,
                "queued": t.queue.len(),
                "current": summary(&current),
                "whatIf": summary(&more),
                "jobs": jobs,
            })
        })
        .collect();
    Ok(json!({ "v": 1, "at": iso(s.now), "addBays": add_bays, "targets": targets }))
}

/// One target of the runner graph.
fn graph_target(t: &model::TargetView) -> Value {
    let nodes: Vec<Value> = t
        .nodes
        .iter()
        .map(|n| {
            json!({
                "name": n.node.name,
                "ready": n.node.ready,
                "bays": n.bays.iter().map(graph_bay).collect::<Vec<_>>(),
            })
        })
        .collect();
    json!({
        "id": t.target.id,
        "name": t.target.name,
        "ok": t.target.ok,
        "error": t.target.error,
        "slots": t.slots,
        "running": t.running_count,
        "queued": t.queue.len(),
        "nodes": nodes,
    })
}

/// One bay of the runner graph: since when it's held, by which job or runner pod.
fn graph_bay(b: &model::Bay) -> Value {
    let job = b.job.as_ref().map(|j| {
        json!({
            "id": j.job.id,
            "repo": j.repo_full,
            "name": j.job.name,
            "branch": j.job.branch,
            "status": kind_name(j.kind),
            "startedAt": j.job.started_at,
        })
    });
    json!({
        "since": b.since,
        "job": job,
        "pod": b.pod.as_ref().map(|p| p.name.clone()),
    })
}

// ---------------------------------------------------------------------------------------
// Planning: what a desired-state file would change, without changing anything.

/// One target from a fleet file: which target (id or name), and the repos it should serve.
struct FleetTarget {
    id: String,
    repos: Vec<String>,
}

/// Read a fleet file: `{"targets":[{"id":"pi","repos":["acme/web","acme/api"]}]}`. Each id is
/// a target's id or name; each repo is owner/name.
fn read_fleet(file: &Path) -> Result<Vec<FleetTarget>, String> {
    let text = std::fs::read_to_string(file)
        .map_err(|e| format!("Couldn't read the fleet file {}: {e}", file.display()))?;
    let doc: Value = serde_json::from_str(&text)
        .map_err(|e| format!("The fleet file {} isn't valid JSON: {e}", file.display()))?;
    let targets = doc
        .get("targets")
        .and_then(Value::as_array)
        .ok_or_else(|| {
            format!(
                "The fleet file {} needs a \"targets\" list: {{\"targets\":[{{\"id\":\"pi\",\"repos\":[\"acme/web\"]}}]}}.",
                file.display()
            )
        })?;
    let mut out = Vec::new();
    for (i, t) in targets.iter().enumerate() {
        let id = t
            .get("id")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|id| !id.is_empty())
            .ok_or_else(|| {
                format!(
                    "Target {} in {} needs an id: the target's id or name.",
                    i + 1,
                    file.display()
                )
            })?;
        let repos = t.get("repos").and_then(Value::as_array).ok_or_else(|| {
            format!(
                "Target {id:?} in {} needs a \"repos\" list of owner/name.",
                file.display()
            )
        })?;
        let mut wanted = Vec::new();
        for r in repos {
            let r = r.as_str().ok_or_else(|| {
                format!("Target {id:?}: each repo is a string, like \"acme/web\".")
            })?;
            if !valid_repo(r) {
                return Err(format!(
                    "Target {id:?}: {r:?} isn't a repo. Give it as owner/name, like acme/web."
                ));
            }
            wanted.push(r.to_string());
        }
        out.push(FleetTarget {
            id: id.to_string(),
            repos: wanted,
        });
    }
    Ok(out)
}

/// Repos as a set keyed by lowercase (GitHub names ignore case), keeping the first spelling.
fn repo_set(repos: impl IntoIterator<Item = String>) -> BTreeMap<String, String> {
    let mut set = BTreeMap::new();
    for r in repos {
        set.entry(r.to_lowercase()).or_insert(r);
    }
    set
}

/// The repos one target serves, from the last poll: the state's repo entries whose target
/// ids include it.
fn served_repos(s: &Snapshot, target_id: &str) -> Vec<String> {
    s.state
        .repos
        .iter()
        .filter(|r| r.target_ids.iter().any(|id| id == target_id))
        .map(|r| r.full())
        .collect()
}

/// The plan a fleet file implies against what the targets serve now: per target the repos to
/// add and remove, and the ones already there. Targets not in the file are left alone.
fn plan_fleet(s: &Snapshot, config: &Config, file: &Path) -> Result<Value, String> {
    let wanted = read_fleet(file)?;
    // Everything we know as a target: the config's (enabled or not) and what was polled
    // (the demo has no config, only state).
    let mut known: Vec<(String, String)> = config
        .targets
        .iter()
        .map(|t| (t.id.clone(), t.name.clone()))
        .collect();
    for t in &s.state.targets {
        if !known.iter().any(|(id, _)| *id == t.id) {
            known.push((t.id.clone(), t.name.clone()));
        }
    }
    let known_text = || {
        let names: Vec<String> = known
            .iter()
            .map(|(id, name)| format!("{id} ({name})"))
            .collect();
        if names.is_empty() {
            "none".to_string()
        } else {
            names.join(", ")
        }
    };
    let mut planned: Vec<(&str, &str, BTreeMap<String, String>)> = Vec::new();
    for t in &wanted {
        let (id, name) = known
            .iter()
            .find(|(id, name)| *id == t.id || *name == t.id)
            .map(|(id, name)| (id.as_str(), name.as_str()))
            .ok_or_else(|| format!("No target {:?}. Known targets: {}.", t.id, known_text()))?;
        if planned.iter().any(|(other, _, _)| *other == id) {
            return Err(format!(
                "Target {id:?} is in the fleet file more than once."
            ));
        }
        planned.push((id, name, repo_set(t.repos.clone())));
    }
    let mut targets = Vec::new();
    let (mut adds, mut removes) = (0, 0);
    for (id, name, wanted) in planned {
        let served = repo_set(served_repos(s, id));
        let add: Vec<String> = wanted
            .iter()
            .filter(|(k, _)| !served.contains_key(*k))
            .map(|(_, r)| r.clone())
            .collect();
        let remove: Vec<String> = served
            .iter()
            .filter(|(k, _)| !wanted.contains_key(*k))
            .map(|(_, r)| r.clone())
            .collect();
        let same: Vec<String> = wanted
            .iter()
            .filter(|(k, _)| served.contains_key(*k))
            .map(|(_, r)| r.clone())
            .collect();
        adds += add.len();
        removes += remove.len();
        targets.push(json!({
            "id": id,
            "name": name,
            "add": add,
            "remove": remove,
            "same": same,
        }));
    }
    Ok(json!({ "v": 1, "at": s.now, "targets": targets, "add": adds, "remove": removes }))
}

/// What applying a fleet file did: the plan document with each change's result (`applied`), and
/// the first failure, said with its target and repo (the apply stops there).
#[derive(Debug)]
pub struct FleetOutcome {
    pub document: Value,
    pub error: Option<String>,
}

impl Pitwall {
    /// The plan a fleet file implies, against what the targets serve now. Nothing is applied.
    pub fn fleet_plan(&mut self, file: &Path) -> Result<Value, String> {
        let snap = self.snapshot();
        plan_fleet(&snap, &self.config, file)
    }

    /// One target's right-sizing view: per repo its runner request, what its jobs really used
    /// (from stored history) and a suggestion with the scale set's values, plus the bays now
    /// and after. Reads only; changes nothing.
    pub fn rightsize(&mut self, target: &str) -> Result<Value, String> {
        let snap = self.snapshot();
        let known: Vec<String> = snap
            .state
            .targets
            .iter()
            .map(|t| format!("{} ({})", t.id, t.name))
            .collect();
        let t = snap
            .state
            .targets
            .iter()
            .find(|t| t.id == target || t.name == target)
            .ok_or_else(|| {
                format!(
                    "No target {target:?}. Known targets: {}.",
                    if known.is_empty() {
                        "none".to_string()
                    } else {
                        known.join(", ")
                    }
                )
            })?;
        Ok(pitwall_core::rightsize::right_size(
            std::slice::from_ref(t),
            &self.history,
            snap.now,
            14,
            5,
        ))
    }

    /// Apply a fleet file's plan: per target, the removals first (freeing bays), then the
    /// additions, one repo at a time, each through the same checks as `repo add`/`repo
    /// remove`. Without `yes` it only plans, a dry run. Progress lines go to `on_line`; the
    /// first failure stops it.
    pub fn fleet_apply(
        &mut self,
        file: &Path,
        yes: bool,
        on_line: impl FnMut(String) + Send + 'static,
    ) -> Result<FleetOutcome, String> {
        if !yes {
            let mut document = self.fleet_plan(file)?;
            document["applied"] = json!([]);
            return Ok(FleetOutcome {
                document,
                error: None,
            });
        }
        self.refuse_demo()?;
        // Planning first checks the whole file: every target known, every repo plain, no
        // target twice. Then each change is checked again against the live state as it goes.
        let mut document = self.fleet_plan(file)?;
        let targets = document["targets"].as_array().cloned().unwrap_or_default();
        let sink = Arc::new(Mutex::new(on_line));
        let mut applied = Vec::new();
        let mut error = None;
        'targets: for t in &targets {
            let id = t["id"].as_str().unwrap_or_default();
            let mut changes: Vec<(&str, String)> = Vec::new();
            for (op, list) in [("remove", &t["remove"]), ("add", &t["add"])] {
                for repo in list.as_array().into_iter().flatten() {
                    changes.push((op, repo.as_str().unwrap_or_default().to_string()));
                }
            }
            for (op, repo) in changes {
                let doing = if op == "add" { "adding" } else { "removing" };
                sink.lock().unwrap()(format!("{id}: {doing} {repo}"));
                let change = match self.check_repo(op, &repo, Some(id)) {
                    Ok(c) => c,
                    Err(e) => {
                        applied.push(json!({ "target": id, "op": op, "repo": repo,
                                             "ok": false, "error": e }));
                        error = Some(format!("{id}: {doing} {repo} failed: {e}"));
                        break 'targets;
                    }
                };
                let lines = sink.clone();
                let done = self.apply_quiet(&change, move |line| {
                    lines.lock().unwrap()(format!("  {line}"));
                });
                if let Some(path) = &self.audit {
                    let (ok, message) = match &done {
                        Ok(v) => (true, v["message"].as_str().map(String::from)),
                        Err(e) => (false, Some(e.clone())),
                    };
                    audit::record(
                        path,
                        &audit::entry(
                            "cli",
                            "fleet",
                            Some(id),
                            json!({ "op": op, "repo": &repo }),
                            ok,
                            message.as_deref(),
                        ),
                    );
                }
                match done {
                    Ok(v) => applied.push(json!({ "target": id, "op": op, "repo": repo,
                                                  "ok": true, "message": v["message"] })),
                    Err(e) => {
                        applied.push(json!({ "target": id, "op": op, "repo": repo,
                                             "ok": false, "error": e }));
                        error = Some(format!("{id}: {doing} {repo} failed: {e}"));
                        break 'targets;
                    }
                }
            }
        }
        document["applied"] = Value::Array(applied);
        Ok(FleetOutcome { document, error })
    }
}

/// The repos the targets serve, with their latest job and how they've been doing.
pub fn repos(s: &Snapshot) -> Value {
    let m = &s.model;
    let targets_by_repo: std::collections::HashMap<String, &[String]> = s
        .state
        .repos
        .iter()
        .map(|r| (r.full(), r.target_ids.as_slice()))
        .collect();
    let mut seen = std::collections::HashSet::new();
    let mut out: Vec<Value> = m
        .active_repos
        .iter()
        .chain(&m.quiet_repos)
        .map(|r| {
            let full = format!("{}/{}", r.owner, r.name);
            let targets = targets_by_repo.get(&full).copied().unwrap_or(&[]);
            seen.insert(full.clone());
            json!({
                "repo": full,
                "url": r.url,
                "targets": targets,
                "jobs": r.jobs,
                "running": r.running,
                "queued": r.queued,
                "passRate": ratio(r.pass_rate),
                "runP50Seconds": secs(r.run_p50),
                "waitP50Seconds": secs(r.wait_p50),
                "lastActivity": time(r.last_at),
                "last": r.last.as_ref().map(|j| json!({
                    "id": j.job.id, "name": j.job.name, "status": kind_name(j.kind), "url": j.job.url,
                })),
            })
        })
        .collect();
    // Repos with runners but no jobs yet still belong on the list.
    for r in &s.state.repos {
        let full = r.full();
        if !seen.contains(&full) {
            out.push(
                json!({ "repo": full, "url": r.url, "targets": r.target_ids, "jobs": 0,
                             "running": 0, "queued": 0, "last": null }),
            );
        }
    }
    json!({ "repos": out })
}

/// Pull requests with jobs on the runners, and how each one's latest jobs stand.
pub fn prs(s: &Snapshot) -> Value {
    let mut by_pr: BTreeMap<(String, u64), Vec<JobView>> = BTreeMap::new();
    for j in all_jobs(&s.state) {
        if let Some(n) = j.job.pr {
            by_pr.entry((j.repo_full.clone(), n)).or_default().push(j);
        }
    }
    let mut out: Vec<(i64, Value)> = by_pr
        .into_iter()
        .map(|((repo, n), jobs)| {
            // Only each job's latest attempt counts: a rerun that passed replaces the failure.
            let mut latest: BTreeMap<(String, String), &JobView> = BTreeMap::new();
            for j in &jobs {
                let key = (j.job.workflow.clone(), j.job.name.clone());
                let newer = latest.get(&key).is_none_or(|p| {
                    (j.job.run_id, j.job.attempt) > (p.job.run_id, p.job.attempt)
                });
                if newer {
                    latest.insert(key, j);
                }
            }
            let count = |k: Kind| latest.values().filter(|j| j.kind == k).count();
            let (running, queued, failed, passed) = (
                count(Kind::Running),
                count(Kind::Queued),
                count(Kind::Failure),
                count(Kind::Success),
            );
            let state = if failed > 0 {
                "failing"
            } else if running + queued > 0 {
                "running"
            } else if passed > 0 {
                "passing"
            } else {
                "no result"
            };
            let newest = jobs
                .iter()
                .max_by_key(|j| j.job.created_at)
                .expect("a PR here has jobs");
            let at = jobs
                .iter()
                .filter_map(|j| j.job.completed_at.or(j.job.started_at).or(j.job.created_at))
                .max()
                .unwrap_or(0);
            let failing: Vec<Value> = latest
                .values()
                .filter(|j| j.kind == Kind::Failure)
                .map(|j| json!({ "id": j.job.id, "name": j.job.name, "failedStep": j.steps().and_then(|s| s.3.map(String::from)), "url": j.job.url }))
                .collect();
            let v = json!({
                "repo": repo,
                "pr": n,
                "title": newest.job.title,
                "branch": newest.job.branch,
                "url": format!("https://github.com/{repo}/pull/{n}"),
                "state": state,
                "jobs": latest.len(),
                "running": running,
                "queued": queued,
                "failed": failed,
                "passed": passed,
                "failingJobs": failing,
                "lastActivity": time(Some(at).filter(|t| *t > 0)),
            });
            (at, v)
        })
        .collect();
    out.sort_by_key(|(at, _)| std::cmp::Reverse(*at));
    json!({ "pullRequests": out.into_iter().map(|(_, v)| v).collect::<Vec<_>>() })
}

/// The hosts' vitals and each node's load, as the last snapshot saw them.
pub fn health(s: &Snapshot) -> Value {
    let targets: Vec<Value> = s
        .state
        .targets
        .iter()
        .map(|t| {
            let vitals = t.vitals.as_ref().map(|v| {
                let throttled = v.throttled.as_deref().filter(|x| *x != "0x0");
                json!({
                    "hostname": v.hostname,
                    "load1": v.load,
                    "cpus": v.cpus,
                    "loadPerCpu": ratio(Some(v.load / v.cpus.max(1.0))),
                    "tempC": v.temp_milli_c.map(|m| (m / 100.0).round() / 10.0),
                    "memUse": pct(Some(v.mem_total - v.mem_available), v.mem_total),
                    "memTotalBytes": v.mem_total,
                    "uptimeHours": (v.uptime / 360.0).round() / 10.0,
                    "throttled": throttled,
                })
            });
            let nodes: Vec<Value> = t
                .nodes
                .iter()
                .map(|n| {
                    json!({
                        "name": n.name,
                        "ready": n.ready,
                        "cpuUse": pct(n.usage.as_ref().map(|u| u.cpu_m), n.cpu_m),
                        "memUse": pct(n.usage.as_ref().map(|u| u.mem), n.mem),
                        "cpuMillicores": n.cpu_m,
                        "memBytes": n.mem,
                    })
                })
                .collect();
            json!({
                "target": t.id,
                "name": t.name,
                "ok": t.ok,
                "error": t.error,
                "host": t.host,
                "checkedAt": time(t.checked_at),
                "vitals": vitals,
                "nodes": nodes,
            })
        })
        .collect();
    json!({ "targets": targets })
}

// ---------- The cost ledger ----------

/// The cost ledger's default window, and the longest it takes.
pub const COST_DAYS: usize = 30;
pub const MAX_COST_DAYS: usize = 365;

/// One entry per target (or repo): its bay-hours and how many jobs made them.
#[derive(Default)]
struct Ledger {
    bay_hours: f64,
    jobs: u64,
}

impl Ledger {
    fn add(&mut self, hours: f64) {
        self.bay_hours += hours;
        self.jobs += 1;
    }
}

/// Entries as (key, bay-hours, jobs), busiest first, ties by key.
fn ledger_rows(entries: BTreeMap<String, Ledger>) -> Vec<(String, f64, u64)> {
    let mut rows: Vec<(String, f64, u64)> = entries
        .into_iter()
        .map(|(key, l)| (key, l.bay_hours, l.jobs))
        .collect();
    rows.sort_by(|a, b| b.1.total_cmp(&a.1).then_with(|| a.0.cmp(&b.0)));
    rows
}

impl Pitwall {
    /// The cost ledger: bay-hours from stored history over the last `days` days, one entry per
    /// target and per repo. Each finished job took a bay for as long as it ran
    /// ((completed - started) / 3.6e6 hours), in the window it finished in, attributed to its
    /// target (its id, or "unknown" when it doesn't say) and its repo. `hourly` is a price per
    /// bay-hour: with it the document has an estimated cost, without it both are null (no
    /// default price is invented). It reads history only, so no target is polled.
    pub fn cost(&self, days: usize, hourly: Option<f64>) -> Result<Value, String> {
        if !(1..=MAX_COST_DAYS).contains(&days) {
            return Err(format!(
                "--days takes 1 to {MAX_COST_DAYS} days, not {days}."
            ));
        }
        if let Some(rate) = hourly {
            if !rate.is_finite() || rate < 0.0 {
                return Err(format!(
                    "--hourly takes a non-negative number, like 0.08, not {rate}."
                ));
            }
        }
        let at = now_ms();
        let cutoff = at - days as i64 * 86_400_000;
        let mut by_target: BTreeMap<String, Ledger> = BTreeMap::new();
        let mut by_repo: BTreeMap<String, Ledger> = BTreeMap::new();
        let mut total = 0.0f64;
        for r in &self.history {
            // Only a job that both started and finished took a bay for a measurable time.
            let (Some(started), Some(completed)) = (r.started, r.completed) else {
                continue;
            };
            if completed <= started || completed < cutoff {
                continue;
            }
            let hours = (completed - started) as f64 / 3_600_000.0;
            total += hours;
            let target = r
                .target
                .as_deref()
                .filter(|t| !t.is_empty())
                .unwrap_or("unknown");
            by_target.entry(target.to_string()).or_default().add(hours);
            by_repo.entry(r.repo.clone()).or_default().add(hours);
        }
        let name = |id: &str| {
            self.config
                .targets
                .iter()
                .find(|t| t.id == id)
                .map(|t| t.name.clone())
                .unwrap_or_else(|| id.to_string())
        };
        let targets: Vec<Value> = ledger_rows(by_target)
            .into_iter()
            .map(|(id, bay_hours, jobs)| {
                json!({ "id": id, "name": name(&id), "bayHours": bay_hours, "jobs": jobs })
            })
            .collect();
        let repos: Vec<Value> = ledger_rows(by_repo)
            .into_iter()
            .map(|(repo, bay_hours, jobs)| {
                json!({ "repo": repo, "bayHours": bay_hours, "jobs": jobs })
            })
            .collect();
        Ok(json!({
            "v": 1,
            "at": iso(at),
            "days": days,
            "hourly": hourly,
            "targets": targets,
            "repos": repos,
            "totalBayHours": total,
            "totalCost": hourly.map(|rate| rate * total),
        }))
    }
}

/// The local audit log (audit.jsonl): applied changes, newest first, at most `limit` of them
/// (0: all). Damaged lines are skipped; a missing file is an empty list.
pub fn audit(path: &Path, limit: usize) -> Value {
    Value::Array(audit::read(path, limit))
}

// ---------- Team sync: the local data as one bundle ----------

/// How long finished jobs stay, as src/history.js keeps them: 90 days.
pub const HISTORY_KEEP_MS: i64 = 90 * 86_400_000;
/// How long host health samples stay, as src/health.js keeps them: 30 days.
pub const HEALTH_KEEP_MS: i64 = 30 * 86_400_000;

/// The files a bundle reads and writes: config.json, and history.jsonl and health.jsonl
/// beside it (history follows --history when given).
#[derive(Clone)]
pub struct SyncFiles {
    pub config: PathBuf,
    pub history: PathBuf,
    pub health: PathBuf,
}

impl SyncFiles {
    /// The same places every command looks: config::resolve for the config, history beside
    /// it (or --history), and health beside it.
    pub fn resolve(config: Option<PathBuf>, history: Option<PathBuf>) -> SyncFiles {
        let config = config::resolve(config);
        let history = history.unwrap_or_else(|| config.with_file_name("history.jsonl"));
        let health = config.with_file_name("health.jsonl");
        SyncFiles {
            config,
            history,
            health,
        }
    }
}

/// Epoch milliseconds from a JSON number, whole or not.
fn ms(v: Option<&Value>) -> Option<i64> {
    v.and_then(|x| x.as_i64().or_else(|| x.as_f64().map(|f| f as i64)))
}

/// A history record: a JSON object with an id (the page's historyRecord).
fn is_history(r: &Value) -> bool {
    r.get("id").and_then(Value::as_u64).is_some()
}

/// A health sample: a target and a time (src/health.js's HealthEntry).
fn is_health(s: &Value) -> bool {
    s.get("target").and_then(Value::as_str).is_some() && ms(s.get("t")).is_some()
}

/// A JSONL file's records, skipping blank or damaged lines; `keep` drops lines that aren't
/// records of that kind. A missing file is empty, like every other reader.
fn read_jsonl(path: &Path, keep: impl Fn(&Value) -> bool) -> Result<Vec<Value>, String> {
    let text = match std::fs::read_to_string(path) {
        Ok(t) => t,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(Vec::new()),
        Err(e) => return Err(format!("{}: {e}", path.display())),
    };
    Ok(text
        .lines()
        .filter(|l| !l.trim().is_empty())
        .filter_map(|l| serde_json::from_str::<Value>(l).ok())
        .filter(keep)
        .collect())
}

/// The bundle document: version, time, and exactly the three local files' contents. Nothing
/// else goes in - no host-runner records, tokens or job logs. `config` is null when there is
/// no config.json.
pub fn bundle(config: Option<Value>, history: Vec<Value>, health: Vec<Value>, at: i64) -> Value {
    json!({
        "v": 1,
        "at": at,
        "config": config.unwrap_or(Value::Null),
        "history": history,
        "health": health,
    })
}

/// Read the three files into a bundle. A missing file is empty (and the config null); a
/// damaged config is an error rather than silently left out.
pub fn export(files: &SyncFiles, at: i64) -> Result<Value, String> {
    let config = match std::fs::read_to_string(&files.config) {
        Ok(t) => {
            Some(serde_json::from_str(&t).map_err(|e| format!("{}: {e}", files.config.display()))?)
        }
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => None,
        Err(e) => return Err(format!("{}: {e}", files.config.display())),
    };
    let history = read_jsonl(&files.history, is_history)?;
    let health = read_jsonl(&files.health, is_health)?;
    Ok(bundle(config, history, health, at))
}

/// The demo's bundle: no real config is read, the fictional history, and no health samples.
pub fn demo_export(at: i64) -> Value {
    let history = demo::history(at)
        .into_iter()
        .filter_map(|r| serde_json::to_value(r).ok())
        .collect();
    bundle(None, history, Vec::new(), at)
}

/// Check a parsed bundle: version 1, history and health lists of records, and a config that
/// is a valid Pitwall config when it has one. One readable error otherwise.
fn check_bundle(bundle: &Value) -> Result<(), String> {
    let Some(obj) = bundle.as_object() else {
        return Err("This isn't a Pitwall export: it should be one JSON object.".into());
    };
    match obj.get("v").and_then(Value::as_u64) {
        Some(1) => {}
        Some(v) => {
            return Err(format!(
                "This export is version {v}; this pitwall reads version 1."
            ))
        }
        None => return Err("This isn't a Pitwall export: \"v\" should be 1.".into()),
    }
    let history = obj
        .get("history")
        .and_then(Value::as_array)
        .ok_or_else(|| "This export is damaged: \"history\" should be a list.".to_string())?;
    for (i, r) in history.iter().enumerate() {
        if !r.is_object() {
            return Err(format!("History record {} isn't an object.", i + 1));
        }
        if !is_history(r) {
            return Err(format!("History record {} has no id.", i + 1));
        }
    }
    let health = obj
        .get("health")
        .and_then(Value::as_array)
        .ok_or_else(|| "This export is damaged: \"health\" should be a list.".to_string())?;
    for (i, s) in health.iter().enumerate() {
        if !is_health(s) {
            return Err(format!(
                "Health sample {} needs a target and a time (t).",
                i + 1
            ));
        }
    }
    if let Some(cfg) = obj.get("config").filter(|c| !c.is_null()) {
        let parsed: Config = serde_json::from_value(cfg.clone())
            .map_err(|e| format!("The export's config isn't a Pitwall config: {e}"))?;
        config::validate(&parsed).map_err(|e| format!("The export's config isn't valid: {e}"))?;
    }
    Ok(())
}

/// Parse and check a bundle's text. A damaged bundle is one readable error.
pub fn parse_bundle(text: &str) -> Result<Value, String> {
    let bundle: Value =
        serde_json::from_str(text).map_err(|e| format!("This isn't a Pitwall export: {e}"))?;
    check_bundle(&bundle)?;
    Ok(bundle)
}

/// What a bundle holds, as one document: its version and time, the config's targets, a
/// summary of the history records (count, distinct repos, oldest and newest) and of the health
/// samples (count, distinct targets, oldest and newest). It only reads the bundle it is given:
/// nothing is written and nothing local is touched. Times are ISO 8601, or null when a record
/// has none.
pub fn inspect_bundle(bundle: &Value) -> Result<Value, String> {
    check_bundle(bundle)?;
    let config = match bundle.get("config").filter(|c| !c.is_null()) {
        Some(value) => {
            let cfg: Config = serde_json::from_value(value.clone())
                .map_err(|e| format!("The export's config isn't a Pitwall config: {e}"))?;
            let targets: Vec<Value> = cfg
                .targets
                .iter()
                .map(|t| json!({ "id": t.id, "name": t.name }))
                .collect();
            json!({ "targets": targets })
        }
        None => Value::Null,
    };
    let (mut h_oldest, mut h_newest) = (None::<i64>, None::<i64>);
    let history = bundle["history"].as_array().cloned().unwrap_or_default();
    let mut repos = HashSet::new();
    for r in &history {
        if let Some(repo) = r.get("repo").and_then(Value::as_str) {
            // GitHub names ignore case: the same repo in two spellings is one.
            repos.insert(repo.to_lowercase());
        }
        extend_span(&mut h_oldest, &mut h_newest, history_at(r));
    }
    let (mut s_oldest, mut s_newest) = (None::<i64>, None::<i64>);
    let health = bundle["health"].as_array().cloned().unwrap_or_default();
    let mut targets = HashSet::new();
    for sample in &health {
        if let Some(target) = sample.get("target").and_then(Value::as_str) {
            targets.insert(target.to_string());
        }
        extend_span(&mut s_oldest, &mut s_newest, ms(sample.get("t")));
    }
    Ok(json!({
        "v": bundle["v"],
        "at": ms(bundle.get("at")).map(iso),
        "config": config,
        "history": {
            "count": history.len(),
            "repos": repos.len(),
            "oldest": h_oldest.map(iso),
            "newest": h_newest.map(iso),
        },
        "health": {
            "count": health.len(),
            "targets": targets.len(),
            "oldest": s_oldest.map(iso),
            "newest": s_newest.map(iso),
        },
    }))
}

/// Grow the oldest..newest span with one more time, when there is one.
fn extend_span(oldest: &mut Option<i64>, newest: &mut Option<i64>, t: Option<i64>) {
    let Some(t) = t else { return };
    *oldest = Some(oldest.map_or(t, |o| o.min(t)));
    *newest = Some(newest.map_or(t, |n| n.max(t)));
}

// ---------- Team sync: encrypted bundles ----------

/// The first line of every age file (the age spec's magic): how an encrypted bundle is
/// told apart from a plain one.
const AGE_MAGIC: &[u8] = b"age-encryption.org/v1\n";

/// Whether these bytes are an age-encrypted bundle. A plain bundle is JSON text.
pub fn is_encrypted(bytes: &[u8]) -> bool {
    bytes.starts_with(AGE_MAGIC)
}

/// Encrypt a bundle's text with a passphrase: age's passphrase mode (scrypt), in its
/// binary format. The JSON inside is exactly what a plain export holds.
pub fn encrypt_bundle(text: &str, passphrase: &str) -> Result<Vec<u8>, String> {
    let recipient =
        age::scrypt::Recipient::new(age::secrecy::SecretString::from(passphrase.to_owned()));
    age::encrypt(&recipient, text.as_bytes())
        .map_err(|e| format!("Couldn't encrypt the bundle: {e}"))
}

/// Decrypt an encrypted bundle back to its text. A wrong passphrase and a damaged file
/// are one error: age can't tell them apart, and saying which would help a guesser.
pub fn decrypt_bundle(bytes: &[u8], passphrase: &str) -> Result<String, String> {
    let identity =
        age::scrypt::Identity::new(age::secrecy::SecretString::from(passphrase.to_owned()));
    let plain = age::decrypt(&identity, bytes)
        .map_err(|_| "couldn't decrypt it: wrong passphrase, or the file is damaged".to_string())?;
    String::from_utf8(plain)
        .map_err(|_| "it decrypted to something that isn't a Pitwall export".to_string())
}

/// Merge bundle history into the local records by id: a record already here is kept, and the
/// bundle's copy only fills fields it is missing. Returns the records and how many were added
/// or already there.
fn merge_history(mut local: Vec<Value>, imported: &[Value]) -> (Vec<Value>, usize, usize) {
    let mut index: BTreeMap<u64, usize> = BTreeMap::new();
    for (i, r) in local.iter().enumerate() {
        if let Some(id) = r.get("id").and_then(Value::as_u64) {
            index.insert(id, i);
        }
    }
    let (mut added, mut present) = (0, 0);
    for rec in imported {
        let Some(id) = rec.get("id").and_then(Value::as_u64) else {
            continue;
        };
        match index.get(&id) {
            Some(&i) => {
                present += 1;
                if let (Some(here), Some(theirs)) = (local[i].as_object_mut(), rec.as_object()) {
                    for (k, v) in theirs {
                        here.entry(k.clone()).or_insert_with(|| v.clone());
                    }
                }
            }
            None => {
                index.insert(id, local.len());
                local.push(rec.clone());
                added += 1;
            }
        }
    }
    (local, added, present)
}

/// A health sample's identity: one target at one time.
fn health_key(s: &Value) -> Option<(String, i64)> {
    Some((s.get("target")?.as_str()?.to_string(), ms(s.get("t"))?))
}

/// Merge health samples by (target, t): the local sample is kept when both have one. Returns
/// the samples and how many were added or already there.
fn merge_health(mut local: Vec<Value>, imported: &[Value]) -> (Vec<Value>, usize, usize) {
    let mut seen: HashSet<(String, i64)> = local.iter().filter_map(health_key).collect();
    let (mut added, mut present) = (0, 0);
    for s in imported {
        let Some(key) = health_key(s) else {
            continue;
        };
        if seen.contains(&key) {
            present += 1;
        } else {
            seen.insert(key);
            local.push(s.clone());
            added += 1;
        }
    }
    (local, added, present)
}

/// A history record's time: when it finished, else when it was created. None when an old
/// record has neither - the same rule as src/history.js.
fn history_at(r: &Value) -> Option<i64> {
    ms(r.get("completed")).or_else(|| ms(r.get("created")))
}

/// The same for the keep window, where no time counts as 0 (and so is pruned).
fn history_time(r: &Value) -> i64 {
    history_at(r).unwrap_or(0)
}

fn prune_history(records: Vec<Value>, now: i64) -> Vec<Value> {
    records
        .into_iter()
        .filter(|r| history_time(r) >= now - HISTORY_KEEP_MS)
        .collect()
}

fn prune_health(samples: Vec<Value>, now: i64) -> Vec<Value> {
    samples
        .into_iter()
        .filter(|s| ms(s.get("t")).is_some_and(|t| t >= now - HEALTH_KEEP_MS))
        .collect()
}

/// Write through a temporary file and rename, so a crash can't leave half a file.
pub fn write_atomic(path: &Path, text: &str) -> Result<(), String> {
    write_atomic_bytes(path, text.as_bytes())
}

/// The same for bytes: an encrypted bundle is age's binary format, not text.
pub fn write_atomic_bytes(path: &Path, bytes: &[u8]) -> Result<(), String> {
    if let Some(dir) = path.parent().filter(|d| !d.as_os_str().is_empty()) {
        std::fs::create_dir_all(dir).map_err(|e| format!("{}: {e}", dir.display()))?;
    }
    let mut name = path
        .file_name()
        .ok_or_else(|| format!("{}: not a file", path.display()))?
        .to_os_string();
    name.push(".tmp");
    let tmp = path.with_file_name(name);
    std::fs::write(&tmp, bytes).map_err(|e| format!("{}: {e}", tmp.display()))?;
    std::fs::rename(&tmp, path).map_err(|e| format!("{}: {e}", path.display()))
}

/// Write `text` unless the file already holds it (and don't create an empty file just for an
/// empty list).
fn write_if_changed(path: &Path, text: &str) -> Result<(), String> {
    match std::fs::read_to_string(path) {
        Ok(old) if old == text => Ok(()),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound && text.is_empty() => Ok(()),
        _ => write_atomic(path, text),
    }
}

/// One JSON object per line.
fn write_jsonl(path: &Path, records: &[Value]) -> Result<(), String> {
    let mut text = String::new();
    for r in records {
        text.push_str(&serde_json::to_string(r).map_err(|e| e.to_string())?);
        text.push('\n');
    }
    write_if_changed(path, &text)
}

/// What merging a bundle into local data gives: the records, the config to write (when it
/// was asked for) and the same counts `pitwall import` reports. Nothing has been written.
pub struct Merged {
    pub history: Vec<Value>,
    pub health: Vec<Value>,
    pub config: Option<Config>,
    pub history_added: usize,
    pub history_present: usize,
    pub health_added: usize,
    pub health_present: usize,
}

/// The config a bundle brings, when it is being imported: parsed and checked again. None
/// when the caller didn't ask for it. A bundle with no config is an error, like --config.
fn bundle_config(bundle: &Value, with_config: bool) -> Result<Option<Config>, String> {
    if !with_config {
        return Ok(None);
    }
    let value = bundle
        .get("config")
        .filter(|c| !c.is_null())
        .ok_or("This export has no config to import.")?;
    let cfg: Config = serde_json::from_value(value.clone())
        .map_err(|e| format!("The export's config isn't a Pitwall config: {e}"))?;
    config::validate(&cfg).map_err(|e| format!("The export's config isn't valid: {e}"))?;
    Ok(Some(cfg))
}

/// Merge a bundle into local records: history by id (the local record wins, the bundle's
/// copy fills its gaps) and health by (target, t) (the local sample wins), both pruned to the
/// app's keep windows. The config is merged only with `with_config`. Pure: it reads and
/// writes nothing, so the page (src/bundle.js) and the CLI are tested on the same fixture.
pub fn merge_bundle(
    bundle: &Value,
    history: Vec<Value>,
    health: Vec<Value>,
    with_config: bool,
    now: i64,
) -> Result<Merged, String> {
    check_bundle(bundle)?;
    let config = bundle_config(bundle, with_config)?;
    let history_in = bundle["history"].as_array().cloned().unwrap_or_default();
    let health_in = bundle["health"].as_array().cloned().unwrap_or_default();
    let (history, history_added, history_present) = merge_history(history, &history_in);
    let (health, health_added, health_present) = merge_health(health, &health_in);
    Ok(Merged {
        history: prune_history(history, now),
        health: prune_health(health, now),
        config,
        history_added,
        history_present,
        health_added,
        health_present,
    })
}

/// Merge a bundle into the local files. Nothing is written until the whole bundle is valid
/// and, for the config, the question is answered yes.
///
/// History merges by id (the local record wins, the bundle's copy fills its gaps) and health
/// by (target, t) (the local sample wins); both are then pruned to the app's keep windows.
/// The config is only touched with `with_config`, after `config::validate` and `ask`.
///
/// With `dry_run` it does all of that read-only: the same merge and prune are computed and the
/// config is validated, but nothing is written and no question is asked. The summary is what a
/// real import would report, with `dryRun: true` and the config's `wouldWrite` instead of
/// `written`.
pub fn import_bundle(
    bundle: &Value,
    files: &SyncFiles,
    with_config: bool,
    yes: bool,
    dry_run: bool,
    ask: impl FnOnce(&str, bool) -> Result<(), String>,
    now: i64,
) -> Result<Value, String> {
    check_bundle(bundle)?;
    let config = bundle_config(bundle, with_config)?;
    if let Some(cfg) = &config {
        // A dry run changes nothing, so there is nothing to agree to.
        if !dry_run {
            ask(
                &format!(
                    "Import the config ({} target{}) into {}",
                    cfg.targets.len(),
                    if cfg.targets.len() == 1 { "" } else { "s" },
                    files.config.display()
                ),
                yes,
            )?;
        }
    }

    let Merged {
        history,
        health,
        config,
        history_added,
        history_present,
        health_added,
        health_present,
    } = merge_bundle(
        bundle,
        read_jsonl(&files.history, is_history)?,
        read_jsonl(&files.health, is_health)?,
        with_config,
        now,
    )?;

    let would_write = config.is_some();
    let written = if dry_run {
        false
    } else {
        write_jsonl(&files.history, &history)?;
        write_jsonl(&files.health, &health)?;
        match &config {
            Some(cfg) => {
                config::save(&files.config, cfg)?;
                true
            }
            None => false,
        }
    };
    let config_summary = if dry_run {
        json!({ "written": false, "wouldWrite": would_write })
    } else {
        json!({ "written": written })
    };
    Ok(json!({
        "v": 1,
        "at": now,
        "dryRun": dry_run,
        "history": { "added": history_added, "present": history_present },
        "health": { "added": health_added, "present": health_present },
        "config": config_summary,
    }))
}

fn find_job(state: &State, job_id: u64) -> Result<JobView, String> {
    all_jobs(state)
        .into_iter()
        .find(|j| j.job.id == job_id)
        .ok_or_else(|| {
            format!(
                "No job {job_id} among the recent jobs on your runners. `pitwall jobs` lists them."
            )
        })
}

fn find_run(state: &State, run_id: u64) -> Result<Vec<JobView>, String> {
    let jobs: Vec<JobView> = all_jobs(state)
        .into_iter()
        .filter(|j| j.job.run_id == run_id)
        .collect();
    if jobs.is_empty() {
        return Err(format!(
            "No run {run_id} among the recent runs on your runners. `pitwall jobs` shows run ids."
        ));
    }
    Ok(jobs)
}

impl Pitwall {
    /// The end of a job's log: `lines` lines at most (0 for all Pitwall fetched).
    pub fn log(&mut self, job_id: u64, lines: usize) -> Result<Value, String> {
        let snap = self.snapshot();
        let j = find_job(&snap.state, job_id)?;
        let text = if self.demo {
            demo::log()
        } else {
            logs::fetch(&snap.state, &j)?
        };
        let all: Vec<&str> = text.lines().collect();
        let from = if lines == 0 {
            0
        } else {
            all.len().saturating_sub(lines)
        };
        Ok(json!({
            "job": job_json(&j, snap.now),
            "source": if logs::runner_pod(&snap.state, &j).is_some() { "runner pod (live)" } else { "GitHub" },
            "lines": all.len() - from,
            "truncated": from > 0,
            "log": all[from..].join("\n"),
        }))
    }
}

// ---------------------------------------------------------------------------------------
// Changing things. Each checks what it acts on against the live state first, like the page.

/// A change Pitwall can make, checked and described, for a confirmation prompt.
pub enum Change {
    RerunJob {
        repo: String,
        job: Box<JobView>,
    },
    RerunFailed {
        repo: String,
        run_id: u64,
        failed: usize,
    },
    CancelRun {
        repo: String,
        run_id: u64,
        active: usize,
    },
    Repo {
        op: &'static str,
        owner: String,
        repo: String,
        target: String,
        hosts: Vec<String>,
        label: String,
    },
}

impl Change {
    pub fn describe(&self) -> String {
        match self {
            Change::RerunJob { repo, job } => format!(
                "Rerun job {} \"{}\" ({}) in {repo}",
                job.job.id,
                job.job.name,
                kind_name(job.kind)
            ),
            Change::RerunFailed {
                repo,
                run_id,
                failed,
            } => format!("Rerun the {failed} failed job(s) of run {run_id} in {repo}"),
            Change::CancelRun {
                repo,
                run_id,
                active,
            } => format!("Cancel run {run_id} in {repo} ({active} job(s) still queued or running)"),
            Change::Repo {
                op,
                owner,
                repo,
                target,
                ..
            } => match *op {
                "add" => format!("Give {owner}/{repo} runners on {target}"),
                _ => format!("Take {owner}/{repo}'s runners away from {target}"),
            },
        }
    }

    /// How the audit log names this change: its action, what it was about, and the details.
    fn audit(&self) -> (&'static str, Option<String>, Value) {
        match self {
            Change::RerunJob { repo, job } => (
                "action",
                Some(repo.clone()),
                json!({ "op": "rerun", "id": job.job.id }),
            ),
            Change::RerunFailed { repo, run_id, .. } => (
                "action",
                Some(repo.clone()),
                json!({ "op": "rerun-failed", "id": run_id }),
            ),
            Change::CancelRun { repo, run_id, .. } => (
                "action",
                Some(repo.clone()),
                json!({ "op": "cancel", "id": run_id }),
            ),
            Change::Repo {
                op,
                owner,
                repo,
                target,
                ..
            } => (
                "repo",
                Some(target.clone()),
                json!({ "op": op, "repo": format!("{owner}/{repo}") }),
            ),
        }
    }
}

impl Pitwall {
    pub fn check_rerun_job(&mut self, job_id: u64) -> Result<Change, String> {
        self.refuse_demo()?;
        let job = find_job(&self.snapshot().state, job_id)?;
        if matches!(job.kind, Kind::Running | Kind::Queued) {
            return Err(format!(
                "Job {job_id} is still {}; it can be rerun once it finishes.",
                kind_name(job.kind)
            ));
        }
        Ok(Change::RerunJob {
            repo: job.repo_full.clone(),
            job: Box::new(job),
        })
    }

    pub fn check_rerun_failed(&mut self, run_id: u64) -> Result<Change, String> {
        self.refuse_demo()?;
        let jobs = find_run(&self.snapshot().state, run_id)?;
        let failed = jobs.iter().filter(|j| j.kind == Kind::Failure).count();
        if jobs
            .iter()
            .any(|j| matches!(j.kind, Kind::Running | Kind::Queued))
        {
            return Err(format!(
                "Run {run_id} is still going; rerun its failed jobs once it finishes."
            ));
        }
        if failed == 0 {
            return Err(format!("Run {run_id} has no failed jobs."));
        }
        Ok(Change::RerunFailed {
            repo: jobs[0].repo_full.clone(),
            run_id,
            failed,
        })
    }

    pub fn check_cancel_run(&mut self, run_id: u64) -> Result<Change, String> {
        self.refuse_demo()?;
        let jobs = find_run(&self.snapshot().state, run_id)?;
        let active = jobs
            .iter()
            .filter(|j| matches!(j.kind, Kind::Running | Kind::Queued))
            .count();
        if active == 0 {
            return Err(format!("Run {run_id} has already finished."));
        }
        Ok(Change::CancelRun {
            repo: jobs[0].repo_full.clone(),
            run_id,
            active,
        })
    }

    /// `repo` is owner/name; `target` may be left out when there is only one.
    pub fn check_repo(
        &mut self,
        op: &'static str,
        repo: &str,
        target: Option<&str>,
    ) -> Result<Change, String> {
        self.refuse_demo()?;
        let (owner, name) = repo
            .split_once('/')
            .filter(|_| valid_repo(repo))
            .ok_or("Give the repo as owner/name, like acme/webshop.")?;
        let enabled: Vec<_> = self
            .config
            .targets
            .iter()
            .filter(|t| t.enabled)
            .cloned()
            .collect();
        let conf = match target {
            Some(id) => enabled
                .iter()
                .find(|t| t.id == id || t.name == id)
                .ok_or(format!("No enabled target {id:?}."))?,
            None if enabled.len() == 1 => &enabled[0],
            None => {
                let ids: Vec<_> = enabled.iter().map(|t| t.id.as_str()).collect();
                return Err(format!("Say which target: {}.", ids.join(", ")));
            }
        };
        let snap = self.snapshot();
        let live = snap
            .state
            .targets
            .iter()
            .find(|t| t.id == conf.id)
            .ok_or("That target isn't configured.")?;
        if !live.ok {
            return Err(format!(
                "{} isn't answering ({}), so nothing can change there now.",
                conf.name,
                live.error.as_deref().unwrap_or("no snapshot yet")
            ));
        }
        let has = live
            .repos
            .iter()
            .any(|r| r.owner.eq_ignore_ascii_case(owner) && r.name.eq_ignore_ascii_case(name));
        if op == "add" && has {
            return Err(format!(
                "{owner}/{name} already has runners on {}.",
                conf.name
            ));
        }
        if op == "remove" && !has {
            return Err(format!("{owner}/{name} has no runners on {}.", conf.name));
        }
        Ok(Change::Repo {
            op,
            owner: owner.into(),
            repo: name.into(),
            target: conf.name.clone(),
            hosts: conf.hosts.clone(),
            label: conf.label.clone(),
        })
    }

    fn refuse_demo(&self) -> Result<(), String> {
        if self.demo {
            Err(DEMO_REFUSAL.into())
        } else {
            Ok(())
        }
    }

    /// Make a checked change. Progress lines (repo changes take minutes) go to `on_line`.
    /// The change, made or failed, is recorded in the audit log when there is one.
    pub fn apply(
        &mut self,
        change: &Change,
        on_line: impl FnMut(String) + Send + 'static,
    ) -> Result<Value, String> {
        let result = self.apply_quiet(change, on_line);
        if let Some(path) = &self.audit {
            let (action, target, detail) = change.audit();
            let (ok, message) = match &result {
                Ok(v) => (true, v["message"].as_str().map(String::from)),
                Err(e) => (false, Some(e.clone())),
            };
            audit::record(
                path,
                &audit::entry(
                    "cli",
                    action,
                    target.as_deref(),
                    detail,
                    ok,
                    message.as_deref(),
                ),
            );
        }
        result
    }

    /// Apply without recording it: `fleet apply` records each change as a fleet change instead.
    fn apply_quiet(
        &mut self,
        change: &Change,
        on_line: impl FnMut(String) + Send + 'static,
    ) -> Result<Value, String> {
        self.refuse_demo()?;
        let done = match change {
            Change::RerunJob { repo, job } => {
                gh::post(&format!("repos/{repo}/actions/jobs/{}/rerun", job.job.id))?;
                json!({ "ok": true, "message": format!("Job {} is queued again.", job.job.id) })
            }
            Change::RerunFailed { repo, run_id, .. } => {
                gh::post(&format!(
                    "repos/{repo}/actions/runs/{run_id}/rerun-failed-jobs"
                ))?;
                json!({ "ok": true, "message": format!("Run {run_id}'s failed jobs are queued again.") })
            }
            Change::CancelRun { repo, run_id, .. } => {
                gh::post(&format!("repos/{repo}/actions/runs/{run_id}/cancel"))?;
                json!({ "ok": true, "message": format!("Asked GitHub to cancel run {run_id}.") })
            }
            Change::Repo {
                op,
                owner,
                repo,
                hosts,
                label,
                ..
            } => {
                let lines = Arc::new(Mutex::new(Vec::<String>::new()));
                let seen = lines.clone();
                let mut on_line = on_line;
                let result = repos::change(hosts, op, owner, repo, label, move |l| {
                    seen.lock().unwrap().push(l.clone());
                    on_line(l);
                });
                let steps = lines.lock().unwrap().clone();
                let message = result?;
                json!({ "ok": true, "message": message, "steps": steps })
            }
        };
        self.stale();
        Ok(done)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn n_of(v: &Value) -> u64 {
        v["total"].as_u64().unwrap()
    }

    #[test]
    fn no_negative_zero() {
        assert_eq!(ratio(Some(-0.0)).to_string(), "0.0");
        assert_eq!(ratio(Some(-0.0001)).to_string(), "0.0");
    }

    #[test]
    fn iso_times() {
        assert_eq!(iso(0), "1970-01-01T00:00:00Z");
        assert_eq!(iso(1_796_763_923_000), "2026-12-08T21:05:23Z");
        assert_eq!(iso(951_782_400_000), "2000-02-29T00:00:00Z");
    }

    #[test]
    fn demo_answers_every_question() {
        let mut p = Pitwall::demo();
        let s = p.snapshot();
        let st = status(&s, true);
        assert_eq!(st["demo"], true);
        assert_eq!(st["targets"].as_array().unwrap().len(), 1);
        assert!(st["bays"].as_u64().unwrap() > 0);

        let q = queue(&s);
        assert_eq!(q["queued"].as_u64().unwrap() as usize, s.model.queue_count);
        for j in q["jobs"].as_array().unwrap() {
            assert_eq!(j["status"], "queued");
            assert!(j["startsInSeconds"].is_number());
        }

        let running = jobs(&s, "running", None, None, 50).unwrap();
        assert!(running["jobs"]
            .as_array()
            .unwrap()
            .iter()
            .all(|j| j["status"] == "running"));
        let one = jobs(&s, "all", Some("webshop"), None, 2).unwrap();
        assert!(one["shown"].as_u64().unwrap() <= 2);
        assert!(one["jobs"]
            .as_array()
            .unwrap()
            .iter()
            .all(|j| j["repo"] == "acme/webshop"));
        assert!(jobs(&s, "exploded", None, None, 5).is_err());
        // Whose: the demo has an agent pushing as a person, an agent's own app, and a bot.
        let agents = jobs(&s, "all", None, Some("agent"), 500).unwrap();
        let names: std::collections::BTreeSet<&str> = agents["jobs"]
            .as_array()
            .unwrap()
            .iter()
            .map(|j| j["author"]["name"].as_str().unwrap())
            .collect();
        assert_eq!(names, ["Claude", "Copilot"].into_iter().collect());
        let bots = jobs(&s, "all", None, Some("bot"), 500).unwrap();
        assert!(bots["jobs"]
            .as_array()
            .unwrap()
            .iter()
            .all(|j| j["author"]["kind"] == "bot"));
        assert!(n_of(&bots) > 0);
        let people = jobs(&s, "all", None, Some("human"), 500).unwrap();
        let everyone = jobs(&s, "all", None, None, 500).unwrap();
        assert_eq!(n_of(&agents) + n_of(&bots) + n_of(&people), n_of(&everyone));
        assert!(jobs(&s, "all", None, Some("robots"), 5).is_err());

        let r = runners(&s);
        let nodes = r["targets"][0]["nodes"].as_array().unwrap();
        assert!(!nodes.is_empty());
        assert!(repos(&s)["repos"].as_array().unwrap().len() >= 3);
        assert!(health(&s)["targets"][0]["vitals"]["cpus"].is_number());
        let _ = prs(&s);
    }

    fn keys(v: &Value) -> Vec<&str> {
        v.as_object().unwrap().keys().map(String::as_str).collect()
    }

    #[test]
    fn the_demo_graph_has_every_runner() {
        let mut p = Pitwall::demo();
        let s = p.snapshot();
        let g = graph(&s, None).unwrap();
        // The document agents depend on: exactly these keys, nowhere else.
        let mut want = keys(&g);
        want.sort_unstable();
        assert_eq!(want, ["at", "targets", "v"]);
        assert_eq!(g["v"], 1);
        assert_eq!(g["at"], s.now);
        let ts = g["targets"].as_array().unwrap();
        assert_eq!(ts.len(), s.model.targets.len());
        let t = &ts[0];
        let tv = &s.model.targets[0];
        let mut want = keys(t);
        want.sort_unstable();
        assert_eq!(
            want,
            ["error", "id", "name", "nodes", "ok", "queued", "running", "slots"]
        );
        assert_eq!(t["id"], "demo");
        assert_eq!(t["name"], "garage");
        assert_eq!(t["ok"], true);
        assert!(t["error"].is_null());
        assert_eq!(t["slots"], tv.slots as u64);
        assert_eq!(t["running"], tv.running_count as u64);
        assert_eq!(t["queued"], tv.queue.len() as u64);
        let nodes = t["nodes"].as_array().unwrap();
        assert_eq!(nodes.len(), tv.nodes.len());
        for (node, nv) in nodes.iter().zip(&tv.nodes) {
            assert_eq!(node["name"], nv.node.name);
            assert_eq!(node["ready"], nv.node.ready);
            assert_eq!(node["bays"].as_array().unwrap().len(), nv.bays.len());
        }
        let bays: Vec<&Value> = nodes
            .iter()
            .flat_map(|n| n["bays"].as_array().unwrap())
            .collect();
        assert_eq!(bays.len(), tv.slots);
        for b in &bays {
            let mut want = keys(b);
            want.sort_unstable();
            assert_eq!(want, ["job", "pod", "since"]);
            assert!(b["since"].is_i64() || b["since"].is_null());
            assert!(b["pod"].is_string() || b["pod"].is_null());
            match &b["job"] {
                Value::Null => {}
                j => {
                    let mut want = keys(j);
                    want.sort_unstable();
                    assert_eq!(
                        want,
                        ["branch", "id", "name", "repo", "startedAt", "status"]
                    );
                    assert!(!j["repo"].as_str().unwrap().is_empty());
                    assert!(!j["name"].as_str().unwrap().is_empty());
                    assert!(j["startedAt"].is_i64());
                }
            }
        }
        assert!(bays.iter().any(|b| b["job"].is_object()), "a busy bay");
        assert!(bays.iter().any(|b| b["job"].is_null()), "a free bay");
        // One target by id or by name; an unknown one says what there is.
        assert_eq!(
            graph(&s, Some("demo")).unwrap()["targets"]
                .as_array()
                .unwrap()
                .len(),
            1
        );
        assert_eq!(
            graph(&s, Some("garage")).unwrap()["targets"]
                .as_array()
                .unwrap()
                .len(),
            1
        );
        let e = graph(&s, Some("nope")).unwrap_err();
        assert!(e.contains("nope") && e.contains("demo (garage)"), "{e}");
    }

    #[test]
    fn the_demo_predicts_the_queue_with_more_bays() {
        let mut p = Pitwall::demo();
        let s = p.snapshot();
        let doc = predict(&s, 2, None).unwrap();
        let mut want = keys(&doc);
        want.sort_unstable();
        assert_eq!(want, ["addBays", "at", "targets", "v"]);
        assert_eq!(doc["v"], 1);
        assert!(doc["at"].is_string());
        assert_eq!(doc["addBays"], 2);
        let ts = doc["targets"].as_array().unwrap();
        assert_eq!(ts.len(), s.model.targets.len());
        let t = &ts[0];
        let tv = &s.model.targets[0];
        assert_eq!(t["id"], "demo");
        assert_eq!(t["name"], "garage");
        assert_eq!(t["ok"], true);
        assert!(t["error"].is_null());
        assert_eq!(t["slots"], tv.slots as u64);
        assert_eq!(t["queued"], tv.queue.len() as u64);
        let mut want = keys(t);
        want.sort_unstable();
        assert_eq!(
            want,
            ["current", "error", "id", "jobs", "name", "ok", "queued", "slots", "whatIf"]
        );
        for summary in ["current", "whatIf"] {
            let mut want = keys(&t[summary]);
            want.sort_unstable();
            assert_eq!(
                want,
                [
                    "lastFinishSeconds",
                    "lastStartSeconds",
                    "waitP50Seconds",
                    "waitP90Seconds"
                ]
            );
        }
        let jobs = t["jobs"].as_array().unwrap();
        assert_eq!(jobs.len(), tv.queue.len());
        for (j, q) in jobs.iter().zip(&tv.queue) {
            assert_eq!(j["id"], q.job.job.id);
            assert_eq!(j["repo"], q.job.repo_full);
            assert_eq!(j["name"], q.job.job.name);
            for key in ["startsInSeconds", "whatIfStartsInSeconds"] {
                let r = &j[key];
                let (low, mid, high) = (
                    r["low"].as_f64().unwrap(),
                    r["typical"].as_f64().unwrap(),
                    r["high"].as_f64().unwrap(),
                );
                assert!(low <= mid && mid <= high, "{key}: {r}");
            }
            assert!(
                j["whatIfStartsInSeconds"]["typical"].as_f64().unwrap()
                    <= j["startsInSeconds"]["typical"].as_f64().unwrap()
            );
        }
        // One target by id or name; an unknown one says what there is.
        for name in ["demo", "garage"] {
            let one = predict(&s, 0, Some(name)).unwrap();
            assert_eq!(one["targets"].as_array().unwrap().len(), 1);
        }
        let e = predict(&s, 0, Some("nope")).unwrap_err();
        assert!(e.contains("nope") && e.contains("demo (garage)"), "{e}");
        let e = predict(&s, 65, None).unwrap_err();
        assert!(e.contains("0 to 64"), "{e}");
        // More bays never make a wait longer.
        let none = predict(&s, 0, None).unwrap();
        for extra in [1, 4, 64] {
            let more = predict(&s, extra, None).unwrap();
            let a = &none["targets"][0]["current"];
            let b = &more["targets"][0]["whatIf"];
            for k in [
                "waitP50Seconds",
                "waitP90Seconds",
                "lastStartSeconds",
                "lastFinishSeconds",
            ] {
                if let (Some(x), Some(y)) = (a[k].as_f64(), b[k].as_f64()) {
                    assert!(y <= x + 1.0, "{extra} bays: {k} {y} vs {x}");
                }
            }
        }
    }

    #[test]
    fn active_jobs_lead() {
        let mut p = Pitwall::demo();
        let s = p.snapshot();
        let all = jobs(&s, "all", None, None, 500).unwrap();
        let ranks: Vec<u8> = all["jobs"]
            .as_array()
            .unwrap()
            .iter()
            .map(|j| match j["status"].as_str().unwrap() {
                "running" => 0,
                "queued" => 1,
                _ => 2,
            })
            .collect();
        assert!(ranks.windows(2).all(|w| w[0] <= w[1]), "{ranks:?}");
    }

    // ---------- The cost ledger ----------

    fn cost_pitwall(config: Value, history: &[Value]) -> Pitwall {
        Pitwall::live(
            serde_json::from_value(config).unwrap(),
            history
                .iter()
                .map(|r| serde_json::from_value(r.clone()).unwrap())
                .collect(),
        )
    }

    fn close(a: f64, b: f64) -> bool {
        (a - b).abs() < 1e-9
    }

    #[test]
    fn cost_counts_bay_hours_per_target_and_repo() {
        let now = now_ms();
        let h = 3_600_000i64;
        let p = cost_pitwall(
            two_targets(),
            &[
                json!({"id": 1, "repo": "acme/app", "started": now - 2*h, "completed": now - h, "target": "pi"}),
                json!({"id": 2, "repo": "acme/app", "started": now - 4*h, "completed": now - h, "target": "pi"}),
                json!({"id": 3, "repo": "acme/web", "started": now - 3*h, "completed": now - 2*h, "target": "mini"}),
                // Old records say no target: it is "unknown".
                json!({"id": 4, "repo": "acme/web", "started": now - 5*h, "completed": now - 4*h}),
                // Outside the 30-day window (it still counts with --days 60).
                json!({"id": 5, "repo": "acme/old", "started": now - 50*24*h, "completed": now - 50*24*h + 2*h, "target": "pi"}),
                // No times, no duration, or a backwards one: not a bay-hour.
                json!({"id": 6, "repo": "acme/app", "started": now - h}),
                json!({"id": 7, "repo": "acme/app", "completed": now - h}),
                json!({"id": 8, "repo": "acme/app", "started": now - h, "completed": now - h}),
                json!({"id": 9, "repo": "acme/app", "started": now - h, "completed": now - 2*h}),
            ],
        );
        let doc = p.cost(30, None).unwrap();
        let mut want = keys(&doc);
        want.sort_unstable();
        assert_eq!(
            want,
            [
                "at",
                "days",
                "hourly",
                "repos",
                "targets",
                "totalBayHours",
                "totalCost",
                "v"
            ]
        );
        assert_eq!(doc["v"], 1);
        assert!(doc["at"].as_str().unwrap().ends_with('Z'));
        assert_eq!(doc["days"], 30);
        assert!(doc["hourly"].is_null());
        assert!(doc["totalCost"].is_null());
        assert!(close(doc["totalBayHours"].as_f64().unwrap(), 6.0));

        let targets = doc["targets"].as_array().unwrap();
        let got: Vec<(&str, &str, f64, u64)> = targets
            .iter()
            .map(|t| {
                (
                    t["id"].as_str().unwrap(),
                    t["name"].as_str().unwrap(),
                    t["bayHours"].as_f64().unwrap(),
                    t["jobs"].as_u64().unwrap(),
                )
            })
            .collect();
        assert_eq!(got[0].0, "pi");
        assert_eq!(got[0].1, "Pi"); // the config's name
        assert!(close(got[0].2, 4.0) && got[0].3 == 2);
        assert_eq!(got[1], ("mini", "Mac mini", 1.0, 1));
        assert_eq!(got[2], ("unknown", "unknown", 1.0, 1));

        let repos = doc["repos"].as_array().unwrap();
        assert_eq!(repos[0]["repo"], "acme/app");
        assert!(close(repos[0]["bayHours"].as_f64().unwrap(), 4.0));
        assert_eq!(repos[0]["jobs"], 2);
        assert_eq!(repos[1]["repo"], "acme/web");
        assert!(close(repos[1]["bayHours"].as_f64().unwrap(), 2.0));

        // The window: a longer one takes the 50-day-old record too.
        let wide = p.cost(60, None).unwrap();
        assert!(close(wide["totalBayHours"].as_f64().unwrap(), 8.0));
        assert!(close(wide["targets"][0]["bayHours"].as_f64().unwrap(), 6.0));
    }

    #[test]
    fn cost_is_only_priced_when_asked() {
        let now = now_ms();
        let p = cost_pitwall(
            two_targets(),
            &[
                json!({"id": 1, "repo": "acme/app", "started": now - 7_200_000,
                     "completed": now, "target": "pi"}),
            ],
        );
        assert!(!crate::text::cost(&p.cost(30, None).unwrap()).contains("Estimated cost"));
        let priced = p.cost(30, Some(0.08)).unwrap();
        assert_eq!(priced["hourly"], 0.08);
        assert!(close(priced["totalCost"].as_f64().unwrap(), 0.16));
        let text = crate::text::cost(&priced);
        assert!(text.contains("Estimated cost at 0.08/hour: 0.16"), "{text}");
        // A rate of zero is a real answer, not "no price".
        let free = p.cost(30, Some(0.0)).unwrap();
        assert_eq!(free["hourly"], 0.0);
        assert_eq!(free["totalCost"], 0.0);
    }

    #[test]
    fn cost_text_rounds_and_shows_the_five_busiest_repos() {
        let now = now_ms();
        let h = 3_600_000i64;
        let history: Vec<Value> = (0..7)
            .map(|i| {
                json!({"id": i, "repo": format!("acme/r{i}"), "started": now - (i as i64 + 1) * h,
                       "completed": now, "target": "pi"})
            })
            .collect();
        let p = cost_pitwall(two_targets(), &history);
        let doc = p.cost(30, Some(0.5)).unwrap();
        let repos = doc["repos"].as_array().unwrap();
        assert_eq!(repos.len(), 7);
        assert_eq!(repos[0]["repo"], "acme/r6");
        let text = crate::text::cost(&doc);
        assert!(
            text.starts_with("Last 30 days · 7 jobs · 28.0 bay-hours\n"),
            "{text}"
        );
        assert!(text.contains("  Pi  28.0 bay-hours · 7 jobs\n"), "{text}");
        assert!(text.contains("Repos\n"), "{text}");
        assert!(text.contains("acme/r6"), "{text}");
        assert!(!text.contains("acme/r0"), "{text}");
        assert!(text.contains("Estimated cost at 0.5/hour: 14.00"), "{text}");
    }

    #[test]
    fn cost_refuses_bad_flags() {
        let now = now_ms();
        let p = cost_pitwall(
            two_targets(),
            &[json!({"id": 1, "repo": "acme/app", "started": now - 1000,
                     "completed": now, "target": "pi"})],
        );
        for (days, hourly, why) in [
            (0, None, "1 to 365"),
            (366, None, "1 to 365"),
            (30, Some(-0.1), "non-negative"),
            (30, Some(f64::NAN), "non-negative"),
            (30, Some(f64::INFINITY), "non-negative"),
        ] {
            let e = p.cost(days, hourly).unwrap_err();
            assert!(e.contains(why), "{days} {hourly:?}: {e}");
        }
        assert!(p.cost(1, Some(0.0)).is_ok());
        assert!(p.cost(365, None).is_ok());
    }

    #[test]
    fn cost_of_nothing_is_zero() {
        let p = cost_pitwall(two_targets(), &[]);
        let doc = p.cost(30, Some(0.08)).unwrap();
        assert_eq!(doc["targets"], json!([]));
        assert_eq!(doc["repos"], json!([]));
        assert_eq!(doc["totalBayHours"], 0.0);
        assert_eq!(doc["totalCost"], 0.0);
        assert_eq!(
            crate::text::cost(&doc),
            "Last 30 days · 0 jobs · 0.0 bay-hours\nEstimated cost at 0.08/hour: 0.00\n"
        );
    }

    #[test]
    fn the_demo_changes_nothing() {
        let mut p = Pitwall::demo();
        let s = p.snapshot();
        let any = all_jobs(&s.state)[0].job.clone();
        for r in [
            p.check_rerun_job(any.id).map(|_| ()),
            p.check_cancel_run(any.run_id).map(|_| ()),
            p.check_repo("add", "acme/new", None).map(|_| ()),
        ] {
            assert_eq!(r.unwrap_err(), DEMO_REFUSAL);
        }
    }

    #[test]
    fn demo_logs_are_tailed() {
        let mut p = Pitwall::demo();
        let s = p.snapshot();
        let id = all_jobs(&s.state)[0].job.id;
        let log = p.log(id, 3).unwrap();
        assert_eq!(log["lines"], 3);
        assert_eq!(log["log"].as_str().unwrap().lines().count(), 3);
        assert!(p.log(1, 3).is_err());
    }

    fn fleet_file(name: &str, body: &str) -> std::path::PathBuf {
        let dir = std::env::temp_dir().join(format!("pitwall-fleet-{name}-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("fleet.json");
        std::fs::write(&path, body).unwrap();
        path
    }

    fn cleanup(path: &std::path::Path) {
        std::fs::remove_dir_all(path.parent().unwrap()).unwrap();
    }

    #[test]
    fn the_demo_fleet_plan_adds_and_removes() {
        let mut p = Pitwall::demo();
        let path = fleet_file(
            "plan",
            r#"{"targets":[{"id":"garage","repos":["acme/api","acme/new"]}]}"#,
        );
        let plan = p.fleet_plan(&path).unwrap();
        assert_eq!(plan["v"], 1);
        assert!(plan["at"].is_i64());
        let t = &plan["targets"][0];
        assert_eq!(t["id"], "demo");
        assert_eq!(t["name"], "garage");
        assert_eq!(t["add"], json!(["acme/new"]));
        assert_eq!(t["remove"], json!(["acme/docs", "acme/webshop"]));
        assert_eq!(t["same"], json!(["acme/api"]));
        assert_eq!(plan["add"], 1);
        assert_eq!(plan["remove"], 2);
        assert_eq!(
            crate::text::fleet_plan(&plan),
            "demo (garage)\n  + acme/new\n  - acme/docs\n  - acme/webshop\n  = 1 unchanged\n\
             1 target, 1 to add, 2 to remove\n"
        );
        cleanup(&path);
        // By id too, and an empty list means the target should serve nothing.
        let path = fleet_file("by-id", r#"{"targets":[{"id":"demo","repos":[]}]}"#);
        let plan = p.fleet_plan(&path).unwrap();
        assert_eq!(plan["add"], 0);
        assert_eq!(plan["remove"], 3);
        assert!(crate::text::fleet_plan(&plan).contains("0 to add, 3 to remove"));
        cleanup(&path);
    }

    #[test]
    fn a_fleet_plan_with_no_changes_says_nothing_to_do() {
        let mut p = Pitwall::demo();
        let path = fleet_file(
            "same",
            r#"{"targets":[{"id":"demo","repos":["acme/webshop","acme/api","acme/docs"]}]}"#,
        );
        let plan = p.fleet_plan(&path).unwrap();
        assert_eq!(plan["add"], 0);
        assert_eq!(plan["remove"], 0);
        assert_eq!(plan["targets"][0]["same"].as_array().unwrap().len(), 3);
        assert_eq!(crate::text::fleet_plan(&plan), "Nothing to do.\n");
        cleanup(&path);
    }

    #[test]
    fn a_bad_fleet_file_says_why() {
        let mut p = Pitwall::demo();
        let missing = std::env::temp_dir().join("pitwall-fleet-missing/nope.json");
        let e = p.fleet_plan(&missing).unwrap_err();
        assert!(e.contains("Couldn't read the fleet file"), "{e}");

        for (name, body, why) in [
            ("bad-json", "{nope", "isn't valid JSON"),
            (
                "unknown",
                r#"{"targets":[{"id":"nope","repos":["acme/web"]}]}"#,
                "No target \"nope\"",
            ),
            (
                "bad-repo",
                r#"{"targets":[{"id":"demo","repos":["acme"]}]}"#,
                "owner/name",
            ),
            (
                "twice",
                r#"{"targets":[{"id":"demo","repos":[]},{"id":"garage","repos":[]}]}"#,
                "more than once",
            ),
            ("shape", r#"{"targets":[{"repos":[]}]}"#, "needs an id"),
            (
                "no-repos",
                r#"{"targets":[{"id":"demo"}]}"#,
                "needs a \"repos\" list",
            ),
        ] {
            let path = fleet_file(name, body);
            let e = p.fleet_plan(&path).unwrap_err();
            assert!(e.contains(why), "{name}: {e}");
            cleanup(&path);
        }
        let path = fleet_file(
            "known",
            r#"{"targets":[{"id":"nope","repos":["acme/web"]}]}"#,
        );
        let e = p.fleet_plan(&path).unwrap_err();
        assert!(e.contains("demo (garage)"), "{e}");
        cleanup(&path);
    }

    #[test]
    fn the_demo_fleet_apply_is_a_dry_run() {
        let mut p = Pitwall::demo();
        let path = fleet_file(
            "apply-dry",
            r#"{"targets":[{"id":"garage","repos":["acme/api","acme/new"]}]}"#,
        );
        let out = p.fleet_apply(&path, false, |_| {}).unwrap();
        assert!(out.error.is_none());
        // The same plan, plus an empty list of changes: nothing ran.
        assert_eq!(out.document["applied"], json!([]));
        assert_eq!(out.document["add"], 1);
        assert_eq!(out.document["remove"], 2);
        assert_eq!(
            crate::text::fleet_apply(&out.document, false),
            format!(
                "{}Nothing applied. Pass --yes to apply it.\n",
                crate::text::fleet_plan(&out.document)
            )
        );
        cleanup(&path);
    }

    #[test]
    fn the_demo_fleet_apply_refuses() {
        let mut p = Pitwall::demo();
        let path = fleet_file("apply-yes", r#"{"targets":[{"id":"demo","repos":[]}]}"#);
        let e = p.fleet_apply(&path, true, |_| {}).unwrap_err();
        assert_eq!(e, DEMO_REFUSAL);
        cleanup(&path);
    }

    // ---------- Team sync ----------

    fn sync_dir(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("pitwall-sync-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn sync_files(dir: &Path) -> SyncFiles {
        SyncFiles {
            config: dir.join("config.json"),
            history: dir.join("history.jsonl"),
            health: dir.join("health.jsonl"),
        }
    }

    fn write_lines(path: &Path, records: &[Value]) {
        let text: String = records.iter().map(|r| format!("{r}\n")).collect();
        std::fs::write(path, text).unwrap();
    }

    fn read_lines(path: &Path) -> Vec<Value> {
        std::fs::read_to_string(path)
            .unwrap_or_default()
            .lines()
            .map(|l| serde_json::from_str(l).unwrap())
            .collect()
    }

    const NOW: i64 = 1_796_763_923_000;

    fn a_config() -> Value {
        json!({"targets": [{ "id": "pi", "name": "Pi", "hosts": ["tuttnpi"], "label": "pi-k3s",
                             "slotsPerNode": null, "enabled": true }]})
    }

    fn two_targets() -> Value {
        json!({"targets": [
            { "id": "pi", "name": "Pi", "hosts": ["tuttnpi"], "label": "pi-k3s",
              "slotsPerNode": null, "enabled": true },
            { "id": "mini", "name": "Mac mini", "hosts": ["mac-mini"], "label": "mac",
              "slotsPerNode": null, "enabled": true },
        ]})
    }

    #[test]
    fn an_export_without_files_is_empty() {
        let dir = sync_dir("empty");
        let files = sync_files(&dir);
        let b = export(&files, 5).unwrap();
        assert_eq!(
            b,
            json!({"v": 1, "at": 5, "config": null, "history": [], "health": []})
        );
        assert!(!files.config.exists() && !files.history.exists() && !files.health.exists());
        // The demo has fictional history to export, and reads no real file.
        assert!(!demo_export(5)["history"].as_array().unwrap().is_empty());
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn a_bundle_round_trips_into_empty_files() {
        let from = sync_dir("round-from");
        let files = sync_files(&from);
        std::fs::write(&files.config, a_config().to_string()).unwrap();
        write_lines(
            &files.history,
            &[
                json!({"id": 1, "repo": "acme/app", "name": "tests", "completed": NOW - 1000}),
                json!({"id": 2, "repo": "acme/app", "name": "lint", "created": NOW - 2000}),
            ],
        );
        write_lines(
            &files.health,
            &[
                json!({"t": NOW - 60_000, "target": "pi", "load": 0.5}),
                json!({"t": NOW - 120_000, "target": "pi", "temp": 48}),
            ],
        );
        let b = export(&files, NOW).unwrap();
        let mut keys: Vec<&str> = b.as_object().unwrap().keys().map(String::as_str).collect();
        keys.sort_unstable();
        // Only the three files, version and time: no host-runner records, tokens or logs.
        assert_eq!(keys, ["at", "config", "health", "history", "v"]);
        assert_eq!(b["v"], 1);
        assert_eq!(b["at"], NOW);
        assert_eq!(b["config"], a_config());
        assert_eq!(b["history"].as_array().unwrap().len(), 2);
        assert_eq!(b["health"].as_array().unwrap().len(), 2);

        let to = sync_dir("round-to");
        let into = sync_files(&to);
        let summary = import_bundle(&b, &into, true, true, false, |_, _| Ok(()), NOW).unwrap();
        assert_eq!(summary["v"], 1);
        assert_eq!(summary["at"], NOW);
        assert_eq!(summary["history"], json!({"added": 2, "present": 0}));
        assert_eq!(summary["health"], json!({"added": 2, "present": 0}));
        assert_eq!(summary["config"], json!({"written": true}));
        // config.json is saved as the app writes it: parsed back, the same targets.
        let written: Config =
            serde_json::from_str(&std::fs::read_to_string(&into.config).unwrap()).unwrap();
        let want: Config = serde_json::from_value(a_config()).unwrap();
        assert_eq!(
            serde_json::to_value(written).unwrap(),
            serde_json::to_value(want).unwrap()
        );
        assert_eq!(read_lines(&into.history), read_lines(&files.history));
        assert_eq!(read_lines(&into.health), read_lines(&files.health));
        // Importing the same bundle again adds nothing.
        let again = import_bundle(&b, &into, false, false, false, |_, _| Ok(()), NOW).unwrap();
        assert_eq!(again["history"], json!({"added": 0, "present": 2}));
        assert_eq!(again["health"], json!({"added": 0, "present": 2}));
        assert_eq!(again["config"], json!({"written": false}));
        std::fs::remove_dir_all(&from).unwrap();
        std::fs::remove_dir_all(&to).unwrap();
    }

    #[test]
    fn an_encrypted_bundle_round_trips_and_keeps_the_json_inside() {
        let b = bundle(
            Some(a_config()),
            vec![json!({"id": 1, "repo": "acme/app", "completed": NOW})],
            vec![json!({"t": NOW, "target": "pi"})],
            NOW,
        );
        let text = serde_json::to_string_pretty(&b).unwrap();
        assert!(!is_encrypted(text.as_bytes()));
        assert!(!is_encrypted(b""));
        let sealed = encrypt_bundle(&text, "a test passphrase").unwrap();
        assert!(is_encrypted(&sealed));
        assert_ne!(sealed, text.as_bytes());
        let opened = decrypt_bundle(&sealed, "a test passphrase").unwrap();
        assert_eq!(opened, text);
        // What comes out is the same bundle, checked by the same rules.
        assert_eq!(parse_bundle(&opened).unwrap(), b);

        // A wrong passphrase and a cut file are each one error, and neither prints the
        // passphrase.
        let e = decrypt_bundle(&sealed, "another passphrase").unwrap_err();
        assert!(
            e.contains("wrong passphrase, or the file is damaged"),
            "{e}"
        );
        assert!(!e.contains("a test passphrase"), "{e}");
        let mut cut = sealed;
        cut.truncate(cut.len() - 1);
        let e = decrypt_bundle(&cut, "a test passphrase").unwrap_err();
        assert!(
            e.contains("wrong passphrase, or the file is damaged"),
            "{e}"
        );
    }

    #[test]
    fn import_merges_by_id_and_target_time() {
        let dir = sync_dir("merge");
        let files = sync_files(&dir);
        write_lines(
            &files.history,
            &[
                json!({"id": 1, "repo": "acme/app", "name": "kept", "started": 5}),
                json!({"id": 2, "repo": "acme/app", "completed": NOW - 1000}),
                json!({"id": 3, "repo": "old", "completed": NOW - HISTORY_KEEP_MS - 1}),
            ],
        );
        write_lines(
            &files.health,
            &[
                json!({"t": NOW - 100, "target": "pi", "load": 1}),
                json!({"t": NOW - HEALTH_KEEP_MS - 1, "target": "pi", "load": 9}),
            ],
        );
        let b = bundle(
            Some(a_config()),
            vec![
                // Same id: the local record wins, the bundle only fills what it lacks.
                json!({"id": 1, "repo": "acme/app", "name": "from bundle", "started": 99,
                       "completed": NOW - 500}),
                json!({"id": 4, "repo": "acme/app", "completed": NOW - 700}),
                json!({"id": 4, "repo": "acme/app", "completed": NOW - 700}),
            ],
            vec![
                json!({"t": NOW - 100, "target": "pi", "load": 2}),
                json!({"t": NOW - 200, "target": "pi", "load": 3}),
                json!({"t": NOW - 200, "target": "pi", "load": 4}),
            ],
            NOW,
        );
        let summary = import_bundle(
            &b,
            &files,
            false,
            false,
            false,
            |_, _| panic!("no question"),
            NOW,
        )
        .unwrap();
        assert_eq!(summary["history"], json!({"added": 1, "present": 2}));
        assert_eq!(summary["health"], json!({"added": 1, "present": 2}));
        assert_eq!(summary["config"], json!({"written": false}));
        let history = read_lines(&files.history);
        let ids: Vec<u64> = history.iter().map(|r| r["id"].as_u64().unwrap()).collect();
        assert_eq!(ids, [1, 2, 4]);
        assert_eq!(history[0]["name"], "kept");
        assert_eq!(history[0]["started"], 5);
        assert_eq!(history[0]["completed"], NOW - 500);
        // Old records go, health by its own window.
        let health = read_lines(&files.health);
        assert_eq!(health.len(), 2);
        assert_eq!(health[0]["load"], 1);
        assert_eq!(health[1]["load"], 3);
        assert!(!files.config.exists());
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn the_shared_fixture_merges_the_same_as_the_page() {
        // The same file test/bundle.test.js reads: the anti-drift contract with src/bundle.js.
        let fixture: Value =
            serde_json::from_str(include_str!("../../../test/fixtures/import-merge.json")).unwrap();
        let now = fixture["now"].as_i64().unwrap();
        for case in fixture["cases"].as_array().unwrap() {
            let name = case["name"].as_str().unwrap();
            let local = &case["local"];
            let merged = merge_bundle(
                &case["bundle"],
                local["history"].as_array().unwrap().clone(),
                local["health"].as_array().unwrap().clone(),
                case["withConfig"].as_bool().unwrap_or(false),
                now,
            )
            .unwrap_or_else(|e| panic!("{name}: {e}"));

            let ids: Vec<u64> = merged
                .history
                .iter()
                .map(|r| r["id"].as_u64().unwrap())
                .collect();
            let want: Vec<u64> = case["expected"]["historyIds"]
                .as_array()
                .unwrap()
                .iter()
                .map(|v| v.as_u64().unwrap())
                .collect();
            assert_eq!(ids, want, "{name}: history ids");

            let keys: Vec<Value> = merged
                .health
                .iter()
                .map(|s| json!([s["target"], s["t"]]))
                .collect();
            assert_eq!(
                keys,
                case["expected"]["healthKeys"].as_array().unwrap().clone(),
                "{name}: health keys"
            );

            if let Some(fields) = case["expected"]["historyFields"].as_object() {
                for (id, fields) in fields {
                    let rec = merged
                        .history
                        .iter()
                        .find(|r| r["id"].as_u64() == id.parse::<u64>().ok())
                        .unwrap_or_else(|| panic!("{name}: history {id} is there"));
                    for (k, v) in fields.as_object().unwrap() {
                        assert_eq!(&rec[k.as_str()], v, "{name}: history {id}.{k}");
                    }
                }
            }
            if let Some(fields) = case["expected"]["healthFields"].as_array() {
                for (i, fields) in fields.iter().enumerate() {
                    for (k, v) in fields.as_object().unwrap() {
                        assert_eq!(&merged.health[i][k.as_str()], v, "{name}: health {i}.{k}");
                    }
                }
            }

            let summary = json!({
                "history": { "added": merged.history_added, "present": merged.history_present },
                "health": { "added": merged.health_added, "present": merged.health_present },
                "config": { "written": merged.config.is_some() },
            });
            assert_eq!(summary, case["expected"]["summary"], "{name}: summary");
        }
    }

    #[test]
    fn a_damaged_bundle_changes_nothing() {
        let dir = sync_dir("damaged");
        let files = sync_files(&dir);
        let before_history = "{\"id\":1,\"repo\":\"a\",\"completed\":1}\n";
        let before_health = "{\"t\":1,\"target\":\"pi\"}\n";
        std::fs::write(&files.history, before_history).unwrap();
        std::fs::write(&files.health, before_health).unwrap();
        let cases = [
            ("{nope".to_string(), "isn't a Pitwall export"),
            (
                json!({"v": 2, "history": [], "health": []}).to_string(),
                "version 2",
            ),
            (
                json!({"v": 1, "history": {}, "health": []}).to_string(),
                "\"history\" should be a list",
            ),
            (
                json!({"v": 1, "history": [], "health": {}}).to_string(),
                "\"health\" should be a list",
            ),
            (
                json!({"v": 1, "history": [1], "health": []}).to_string(),
                "isn't an object",
            ),
            (
                json!({"v": 1, "history": [{"repo": "a"}], "health": []}).to_string(),
                "has no id",
            ),
            (
                json!({"v": 1, "history": [], "health": [{"t": 1}]}).to_string(),
                "needs a target and a time",
            ),
            (
                json!({"v": 1, "history": [], "health": [],
                       "config": {"targets": [{"id": "x", "name": "", "hosts": [],
                                              "label": "", "enabled": true}]}})
                .to_string(),
                "config isn't valid",
            ),
        ];
        for (text, why) in cases {
            let e = parse_bundle(&text).unwrap_err();
            assert!(e.contains(why), "{why}: {e}");
            // import_bundle checks the same things before writing anything.
            if let Ok(v) = serde_json::from_str::<Value>(&text) {
                let e =
                    import_bundle(&v, &files, true, true, false, |_, _| Ok(()), NOW).unwrap_err();
                assert!(e.contains(why), "{why}: {e}");
                // A dry run fails the same way, without asking anything.
                let e = import_bundle(
                    &v,
                    &files,
                    true,
                    false,
                    true,
                    |_, _| panic!("a dry run asks nothing"),
                    NOW,
                )
                .unwrap_err();
                assert!(e.contains(why), "dry run {why}: {e}");
            }
            assert_eq!(
                std::fs::read_to_string(&files.history).unwrap(),
                before_history
            );
            assert_eq!(
                std::fs::read_to_string(&files.health).unwrap(),
                before_health
            );
            assert!(!files.config.exists());
        }
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn a_dry_run_writes_nothing_and_reports_what_an_import_would() {
        let dir = sync_dir("dry-run");
        let files = sync_files(&dir);
        let before_history = format!(
            "{}\n{}\n",
            json!({"id": 1, "repo": "acme/app", "started": 5}),
            json!({"id": 2, "repo": "acme/app", "completed": NOW - HISTORY_KEEP_MS - 1})
        );
        let before_health = format!(
            "{}\n{}\n",
            json!({"t": NOW - 100, "target": "pi", "load": 1}),
            json!({"t": NOW - HEALTH_KEEP_MS - 1, "target": "pi", "load": 9})
        );
        std::fs::write(&files.history, &before_history).unwrap();
        std::fs::write(&files.health, &before_health).unwrap();
        let b = bundle(
            Some(a_config()),
            vec![
                json!({"id": 1, "repo": "acme/app", "name": "from bundle",
                       "completed": NOW - 500}),
                json!({"id": 3, "repo": "acme/app", "completed": NOW - 700}),
            ],
            vec![
                json!({"t": NOW - 100, "target": "pi", "load": 2}),
                json!({"t": NOW - 200, "target": "pi", "load": 3}),
            ],
            NOW,
        );

        let dry = import_bundle(
            &b,
            &files,
            true,
            false,
            true,
            |_, _| panic!("a dry run asks nothing"),
            NOW,
        )
        .unwrap();
        assert_eq!(dry["dryRun"], true);
        assert_eq!(dry["history"], json!({"added": 1, "present": 1}));
        assert_eq!(dry["health"], json!({"added": 1, "present": 1}));
        assert_eq!(dry["config"], json!({"written": false, "wouldWrite": true}));
        // Byte for byte, nothing changed - and no config was created.
        assert_eq!(
            std::fs::read_to_string(&files.history).unwrap(),
            before_history
        );
        assert_eq!(
            std::fs::read_to_string(&files.health).unwrap(),
            before_health
        );
        assert!(!files.config.exists());
        assert_eq!(
            crate::text::import_summary(&dry),
            "History: 1 added, 1 already there\nHealth: 1 added, 1 already there\n\
             Config: would be written (--dry-run)\nNothing written (--dry-run).\n"
        );

        // The real import right after reports the same counts, and writes.
        let real = import_bundle(&b, &files, true, true, false, |_, _| Ok(()), NOW).unwrap();
        assert_eq!(real["dryRun"], false);
        assert_eq!(real["history"], dry["history"]);
        assert_eq!(real["health"], dry["health"]);
        assert_eq!(real["config"], json!({"written": true}));
        assert!(files.config.exists());
        // The dry run's prune is the real one's: the old records are gone now.
        assert_eq!(read_lines(&files.history).len(), 2);
        assert_eq!(read_lines(&files.health).len(), 2);
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn a_dry_run_creates_no_files() {
        let dir = sync_dir("dry-run-empty");
        let files = sync_files(&dir);
        let b = bundle(
            Some(a_config()),
            vec![json!({"id": 1, "repo": "acme/app", "completed": NOW})],
            vec![json!({"t": NOW, "target": "pi", "load": 1})],
            NOW,
        );
        let dry = import_bundle(
            &b,
            &files,
            true,
            false,
            true,
            |_, _| panic!("a dry run asks nothing"),
            NOW,
        )
        .unwrap();
        assert_eq!(dry["config"], json!({"written": false, "wouldWrite": true}));
        assert!(!files.config.exists() && !files.history.exists() && !files.health.exists());

        // Without --config it reads as a real import without one would.
        let dry = import_bundle(
            &b,
            &files,
            false,
            false,
            true,
            |_, _| panic!("a dry run asks nothing"),
            NOW,
        )
        .unwrap();
        assert_eq!(
            dry["config"],
            json!({"written": false, "wouldWrite": false})
        );
        assert_eq!(
            crate::text::import_summary(&dry),
            "History: 1 added, 0 already there\nHealth: 1 added, 0 already there\n\
             Config: not imported (pass --config to)\nNothing written (--dry-run).\n"
        );
        assert!(!files.config.exists() && !files.history.exists() && !files.health.exists());
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn the_config_is_imported_only_with_a_yes() {
        let dir = sync_dir("config");
        let files = sync_files(&dir);
        let b = bundle(Some(a_config()), vec![], vec![], NOW);

        // No --config: no question, nothing written.
        let summary = import_bundle(
            &b,
            &files,
            false,
            false,
            false,
            |_, _| panic!("shouldn't ask"),
            NOW,
        )
        .unwrap();
        assert_eq!(summary["config"], json!({"written": false}));
        assert!(!files.config.exists());

        // --config asks; a no leaves everything alone.
        let asked = std::cell::RefCell::new(Vec::new());
        let e = import_bundle(
            &b,
            &files,
            true,
            false,
            false,
            |q, yes| {
                asked.borrow_mut().push((q.to_string(), yes));
                Err("Nothing changed.".into())
            },
            NOW,
        )
        .unwrap_err();
        assert_eq!(e, "Nothing changed.");
        assert_eq!(asked.borrow().len(), 1);
        assert!(asked.borrow()[0].0.contains("Import the config"));
        assert!(asked.borrow()[0].0.contains("1 target"));
        assert!(!asked.borrow()[0].1);
        assert!(!files.config.exists());

        // --config --yes writes it.
        let summary = import_bundle(
            &b,
            &files,
            true,
            true,
            false,
            |q, yes| {
                assert!(yes);
                assert!(q.contains("1 target"));
                Ok(())
            },
            NOW,
        )
        .unwrap();
        assert_eq!(summary["config"], json!({"written": true}));
        let written: Config =
            serde_json::from_str(&std::fs::read_to_string(&files.config).unwrap()).unwrap();
        assert_eq!(written.targets[0].id, "pi");

        // A bundle without a config has nothing to import.
        let empty = bundle(None, vec![], vec![], NOW);
        let e = import_bundle(&empty, &files, true, true, false, |_, _| Ok(()), NOW).unwrap_err();
        assert!(e.contains("no config"), "{e}");
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn a_bundle_inspects_what_it_holds() {
        let b = bundle(
            Some(two_targets()),
            vec![
                json!({"id": 1, "repo": "acme/app", "completed": NOW - 90_000}),
                json!({"id": 2, "repo": "acme/app", "created": NOW - 10_000}),
                json!({"id": 3, "repo": "Acme/Web", "completed": NOW - 50_000}),
                json!({"id": 4, "repo": "acme/web", "completed": NOW - 60_000}),
                // An old record with no time still counts, but not in the dates.
                json!({"id": 5, "repo": "acme/app"}),
            ],
            vec![
                json!({"t": NOW - 60_000, "target": "pi"}),
                json!({"t": NOW - 120_000, "target": "pi"}),
                json!({"t": NOW - 30_000, "target": "mini"}),
            ],
            NOW,
        );
        let doc = inspect_bundle(&b).unwrap();
        // The document agents depend on: exactly these keys.
        let mut want = keys(&doc);
        want.sort_unstable();
        assert_eq!(want, ["at", "config", "health", "history", "v"]);
        assert_eq!(doc["v"], 1);
        assert_eq!(doc["at"], iso(NOW));
        assert_eq!(
            doc["config"],
            json!({"targets": [
                {"id": "pi", "name": "Pi"},
                {"id": "mini", "name": "Mac mini"},
            ]})
        );
        assert_eq!(
            doc["history"],
            json!({"count": 5, "repos": 2, "oldest": iso(NOW - 90_000), "newest": iso(NOW - 10_000)})
        );
        assert_eq!(
            doc["health"],
            json!({"count": 3, "targets": 2, "oldest": iso(NOW - 120_000),
                   "newest": iso(NOW - 30_000)})
        );
    }

    #[test]
    fn an_inspected_bundle_reads_as_a_few_lines() {
        let b = bundle(
            Some(two_targets()),
            vec![
                json!({"id": 1, "repo": "acme/app", "completed": NOW - 30 * 86_400_000}),
                json!({"id": 2, "repo": "acme/web", "completed": NOW}),
            ],
            vec![
                json!({"t": NOW - 7 * 86_400_000, "target": "pi"}),
                json!({"t": NOW, "target": "pi"}),
            ],
            NOW,
        );
        let doc = inspect_bundle(&b).unwrap();
        assert_eq!(
            crate::text::bundle("bundle.json", &doc),
            "bundle.json (v1, 2026-12-08 21:05)\n\
             Config: 2 targets (pi \"Pi\", mini \"Mac mini\")\n\
             History: 2 records, 2 repos, 2026-11-08 .. 2026-12-08\n\
             Health: 2 samples, 1 target, 2026-12-01 .. 2026-12-08\n"
        );
    }

    #[test]
    fn an_empty_bundle_inspects_as_none() {
        let doc = inspect_bundle(&bundle(None, vec![], vec![], NOW)).unwrap();
        assert!(doc["config"].is_null());
        assert_eq!(
            doc["history"],
            json!({"count": 0, "repos": 0, "oldest": null, "newest": null})
        );
        assert_eq!(
            doc["health"],
            json!({"count": 0, "targets": 0, "oldest": null, "newest": null})
        );
        assert_eq!(
            crate::text::bundle("empty.json", &doc),
            "empty.json (v1, 2026-12-08 21:05)\nConfig: none\nHistory: none\nHealth: none\n"
        );
        // A bundle with no time still inspects: the header just has the version.
        let doc = inspect_bundle(&json!({"v": 1, "history": [], "health": []})).unwrap();
        assert!(doc["at"].is_null());
        assert_eq!(
            crate::text::bundle("old.json", &doc),
            "old.json (v1)\nConfig: none\nHistory: none\nHealth: none\n"
        );
        // A config with no targets still reads as a config.
        let doc =
            inspect_bundle(&bundle(Some(json!({"targets": []})), vec![], vec![], NOW)).unwrap();
        assert_eq!(doc["config"], json!({"targets": []}));
        assert!(crate::text::bundle("x.json", &doc).contains("Config: 0 targets\n"));
    }

    #[test]
    fn an_encrypted_bundle_inspects_the_same() {
        let b = bundle(
            Some(a_config()),
            vec![json!({"id": 1, "repo": "acme/app", "completed": NOW})],
            vec![json!({"t": NOW, "target": "pi"})],
            NOW,
        );
        let text = serde_json::to_string_pretty(&b).unwrap();
        let sealed = encrypt_bundle(&text, "a test passphrase").unwrap();
        let opened = decrypt_bundle(&sealed, "a test passphrase").unwrap();
        let doc = inspect_bundle(&parse_bundle(&opened).unwrap()).unwrap();
        assert_eq!(
            doc["config"],
            json!({"targets": [{"id": "pi", "name": "Pi"}]})
        );
        assert_eq!(doc["history"]["count"], 1);
        assert_eq!(doc["health"]["count"], 1);
        // A wrong passphrase is the import's one error, and nothing is inspected.
        let e = decrypt_bundle(&sealed, "another passphrase").unwrap_err();
        assert!(e.contains("wrong passphrase"), "{e}");
    }

    #[test]
    fn a_damaged_bundle_cannot_be_inspected() {
        for (b, why) in [
            (json!({"v": 2, "history": [], "health": []}), "version 2"),
            (
                json!({"v": 1, "history": {}, "health": []}),
                "\"history\" should be a list",
            ),
            (
                json!({"v": 1, "history": [1], "health": []}),
                "isn't an object",
            ),
            (
                json!({"v": 1, "history": [{"repo": "a"}], "health": []}),
                "has no id",
            ),
            (
                json!({"v": 1, "history": [], "health": [{"t": 1}]}),
                "needs a target and a time",
            ),
            (
                json!({"v": 1, "history": [], "health": [],
                       "config": {"targets": [{"id": "x", "name": "", "hosts": [],
                                              "label": "", "enabled": true}]}}),
                "config isn't valid",
            ),
        ] {
            let e = inspect_bundle(&b).unwrap_err();
            assert!(e.contains(why), "{why}: {e}");
        }
    }
}
