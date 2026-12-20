//! Turns the poller's state into what the screen shows, ported from src/model.js: per
//! target, its nodes and their bays, and the queue with start estimates; metrics for a time
//! window; per-repo summaries; and the recent jobs across all targets.

use crate::authors::AuthorKind;
use crate::ghost::{best_run, Ghost};
use crate::poller::{HistoryRecord, Job, Node, Pod, State, TargetState, Vitals};
use std::collections::HashMap;

/// With no run time on record, assume a job takes this long.
pub const UNKNOWN_RUN: f64 = 10.0 * 60e3;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Kind {
    Running,
    Queued,
    Success,
    Failure,
    Cancelled,
    Skipped,
}

impl Kind {
    pub fn of(j: &Job) -> Kind {
        match (j.status.as_str(), j.conclusion.as_deref()) {
            ("in_progress", _) => Kind::Running,
            ("queued" | "waiting" | "pending" | "requested", _) => Kind::Queued,
            (_, Some("success")) => Kind::Success,
            (_, Some("failure" | "timed_out")) => Kind::Failure,
            (_, Some("skipped")) => Kind::Skipped,
            _ => Kind::Cancelled,
        }
    }

    pub fn label(self) -> &'static str {
        match self {
            Kind::Running => "Running",
            Kind::Queued => "Queued",
            Kind::Success => "Passed",
            Kind::Failure => "Failed",
            Kind::Cancelled => "Cancelled",
            Kind::Skipped => "Skipped",
        }
    }
}

/// A job with the repo it belongs to.
#[derive(Clone, Debug)]
pub struct JobView {
    pub repo: String,
    pub repo_full: String,
    pub kind: Kind,
    pub job: Job,
}

impl JobView {
    pub fn wait_ms(&self) -> Option<i64> {
        Some(self.job.started_at? - self.job.created_at?)
    }
    pub fn run_ms(&self) -> Option<i64> {
        Some(self.job.completed_at? - self.job.started_at?)
    }
    /// Finished with a result worth counting (not skipped or cancelled), as src/model.js counts.
    pub fn counted(&self) -> bool {
        self.job.status == "completed"
            && !matches!(
                self.job.conclusion.as_deref(),
                Some("skipped" | "cancelled")
            )
    }
    /// (done, total, current step name, failed step name)
    pub fn steps(&self) -> Option<(usize, usize, Option<&str>, Option<&str>)> {
        let s = &self.job.steps;
        if s.is_empty() {
            return None;
        }
        Some((
            s.iter().filter(|x| x.status == "completed").count(),
            s.len(),
            s.iter()
                .find(|x| x.status == "in_progress")
                .map(|x| x.name.as_str()),
            s.iter()
                .find(|x| x.conclusion.as_deref() == Some("failure"))
                .map(|x| x.name.as_str()),
        ))
    }
}

/// One bay: a runner slot on a node. Idle when it has neither a job nor a pod.
#[derive(Clone, Debug, Default)]
pub struct Bay {
    pub job: Option<JobView>,
    pub pod: Option<Pod>,
    pub repo: Option<String>,
    pub since: Option<i64>,
    /// The job's typical run time, from what it has taken before.
    pub expected: Option<f64>,
    /// The fastest passing run of the same job before this one (see ghost::best_run).
    pub ghost: Option<Ghost>,
}

impl Bay {
    pub fn idle(&self) -> bool {
        self.job.is_none() && self.pod.is_none()
    }
}

#[derive(Clone, Debug)]
pub struct NodeView {
    pub node: Node,
    pub slots: usize,
    pub bays: Vec<Bay>,
    pub busy: usize,
    /// The SSH host's vitals, when this node is that host.
    pub vitals: Option<Vitals>,
}

#[derive(Clone, Debug)]
pub struct Queued {
    pub job: JobView,
    pub since: Option<i64>,
    pub run_ms: f64,
    /// When it should start: typical, and the range from quick and slow run times.
    pub starts_at: f64,
    pub starts_low: f64,
    pub starts_high: f64,
}

/// One queued job's start under a what-if, with the quick-to-slow range.
#[derive(Clone, Debug, PartialEq)]
pub struct Predict {
    pub id: u64,
    pub repo: String,
    pub name: String,
    /// Absolute times (ms since the epoch).
    pub starts_at: f64,
    pub starts_low: f64,
    pub starts_high: f64,
}

/// A target's queue replayed with more bays: each waiting job's start, and the summary
/// numbers a CLI shows.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct WhatIf {
    pub waits: Vec<Predict>,
    /// The median and 90th percentile of each queued job's wait (start - created).
    pub wait_p50: Option<f64>,
    pub wait_p90: Option<f64>,
    /// The latest start, and the latest finish (start + typical run): when the queue is done.
    pub last_start: Option<f64>,
    pub last_finish: Option<f64>,
}

/// A runner pod that has held a bay this long without a job: the runners aren't being
/// given work.
pub const STUCK_MS: i64 = 5 * 60_000;

/// One item on a target's timeline: a job that ran or is running, or a runner pod holding a
/// bay. Mirrors the page's spans/holding entries (the page also marks muted ones under a
/// filter, which the core model doesn't have).
#[derive(Clone, Debug, Default)]
pub struct Span {
    pub job: Option<JobView>,
    pub pod: Option<Pod>,
    pub repo: Option<String>,
    pub start: i64,
    pub end: i64,
    pub starting: bool,
    pub stuck: bool,
    pub muted: bool,
}

#[derive(Clone, Debug, Default, PartialEq)]
pub struct Stuck {
    pub runners: usize,
    pub since: i64,
    pub queued: usize,
}

#[derive(Clone, Debug)]
pub struct TargetView {
    pub target: TargetState,
    pub nodes: Vec<NodeView>,
    /// Runner pods the scheduler hasn't placed on a node yet.
    pub waiting: Vec<Bay>,
    pub queue: Vec<Queued>,
    pub slots: usize,
    pub running_count: usize,
    /// Runners up for a while with no job, while jobs wait, or None.
    pub stuck: Option<Stuck>,
    /// Jobs that started, as timeline items.
    pub spans: Vec<Span>,
    /// Runner pods holding a bay before they get a job.
    pub holding: Vec<Span>,
    /// spans + holding, one lane per bay, each lane in start order.
    pub lanes: Vec<Vec<Span>>,
}

#[derive(Clone, Debug)]
pub struct RepoView {
    pub owner: String,
    pub name: String,
    pub url: String,
    pub jobs: usize,
    pub running: usize,
    pub queued: usize,
    /// The latest job that got a runner, else the latest job.
    pub last: Option<JobView>,
    pub pass_rate: Option<f64>,
    pub run_p50: Option<f64>,
    pub wait_p50: Option<f64>,
    pub last_at: Option<i64>,
}

#[derive(Clone, Debug, Default)]
pub struct Metrics {
    pub jobs: usize,
    pub failed: usize,
    pub pass_rate: Option<f64>,
    pub wait_p50: Option<f64>,
    pub wait_p90: Option<f64>,
    pub run_p50: Option<f64>,
    /// Share of bay time in use over the window.
    pub busy: f64,
    pub cancelled: usize,
    /// Cancelled before a runner ever took them: a sign of a queue nothing is draining.
    pub never_started: usize,
    pub started: usize,
    pub waiting: usize,
}

/// How many jobs each kind of author started, across every target.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct AuthorCounts {
    pub human: usize,
    pub bot: usize,
    pub agent: usize,
}

/// A non-human author and how many jobs it has.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct NamedAuthor {
    pub kind: AuthorKind,
    pub name: String,
    pub jobs: usize,
}

#[derive(Clone, Debug)]
pub struct Model {
    pub targets: Vec<TargetView>,
    pub metrics: Metrics,
    /// Every job's author, counted; waiting jobs too.
    pub authors: AuthorCounts,
    /// The bots and agents, busiest first.
    pub authors_named: Vec<NamedAuthor>,
    /// Repos with jobs: active ones first, then by latest activity.
    pub active_repos: Vec<RepoView>,
    pub quiet_repos: Vec<RepoView>,
    /// Jobs that got a runner or finished, newest first (running ones lead).
    pub recent: Vec<JobView>,
    pub running_count: usize,
    pub queue_count: usize,
    pub total_slots: usize,
    /// Jobs still waiting or running although a newer run of the same workflow replaced them.
    pub stale_jobs: usize,
    /// Past run times, for estimates (the queue's here, and a push's in eta).
    pub times: RunTimes,
}

pub fn quantile_sorted(sorted: &[f64], q: f64) -> Option<f64> {
    if sorted.is_empty() {
        return None;
    }
    Some(sorted[((q * sorted.len() as f64).floor() as usize).min(sorted.len() - 1)])
}

pub fn quantile(xs: &[f64], q: f64) -> Option<f64> {
    if xs.is_empty() {
        return None;
    }
    let mut s = xs.to_vec();
    s.sort_by(f64::total_cmp);
    quantile_sorted(&s, q)
}

/// Bays a node offers: the target's override, else how many runner requests fit in ~95% of its CPU.
pub(crate) fn node_slots(t: &TargetState, n: &Node) -> usize {
    if !n.ready || !n.schedulable {
        return 0;
    }
    if let Some(s) = n.slots_fixed {
        return s as usize; // a plain runner: one job at a time
    }
    if let Some(s) = t.slots_per_node {
        return s as usize;
    }
    if t.runner_cpu_m > 0.0 && n.cpu_m.is_finite() {
        ((n.cpu_m * 0.95) / t.runner_cpu_m).floor().max(1.0) as usize
    } else {
        1
    }
}

/// Run times per (repo, job name) and per repo, pre-sorted for O(1) quantile lookups.
#[derive(Clone, Debug, Default)]
pub struct RunTimes {
    by_job: HashMap<String, HashMap<String, Vec<f64>>>,
    by_repo: HashMap<String, Vec<f64>>,
}

/// What a run-time estimate is based on.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Basis {
    /// Earlier runs of the same job.
    Job,
    /// Only the repo's other jobs.
    Repo,
    /// Nothing on record: UNKNOWN_RUN.
    Guess,
}

impl RunTimes {
    fn note(&mut self, repo: &str, name: &str, d: f64) {
        self.by_job
            .entry(repo.to_string())
            .or_default()
            .entry(name.to_string())
            .or_default()
            .push(d);
        self.by_repo.entry(repo.to_string()).or_default().push(d);
    }
    fn finish(&mut self) {
        for jobs in self.by_job.values_mut() {
            for xs in jobs.values_mut() {
                xs.sort_by(f64::total_cmp);
            }
        }
        for xs in self.by_repo.values_mut() {
            xs.sort_by(f64::total_cmp);
        }
    }
    /// The run times an estimate for this job draws on, and what they are.
    pub fn samples(&self, j: &JobView) -> (&[f64], Basis) {
        if let Some(xs) = self.by_job.get(&j.repo).and_then(|m| m.get(&j.job.name)) {
            (xs, Basis::Job)
        } else if let Some(xs) = self.by_repo.get(&j.repo) {
            (xs, Basis::Repo)
        } else {
            (&[], Basis::Guess)
        }
    }
    /// A job's run time at quantile q of what it has taken before.
    pub fn expected(&self, j: &JobView, q: f64) -> Option<f64> {
        quantile_sorted(self.samples(j).0, q)
    }
    /// The same, or UNKNOWN_RUN with nothing on record.
    pub fn run(&self, j: &JobView, q: f64) -> f64 {
        self.expected(j, q).unwrap_or(UNKNOWN_RUN)
    }
}

/// When a bay should be free for the next job, with run times at quantile q. A busy bay
/// frees at its job's start plus its expected run, but never sooner than 30 s from now.
pub fn bay_free_at(b: &Bay, now: i64, times: &RunTimes, q: f64) -> f64 {
    let nowf = now as f64;
    match (&b.job, b.since) {
        _ if b.idle() => nowf,
        (Some(j), Some(s)) => (nowf + 30e3).max(s as f64 + times.run(j, q)),
        (_, Some(s)) => (nowf + 30e3).max(s as f64 + UNKNOWN_RUN),
        _ => nowf + 30e3,
    }
}

/// Every bay's free time on a target, or one lane free now when we know of no bays.
pub fn lanes(t: &TargetView, now: i64, times: &RunTimes, q: f64) -> Vec<f64> {
    let free: Vec<f64> = t
        .nodes
        .iter()
        .flat_map(|n| &n.bays)
        .map(|b| bay_free_at(b, now, times, q))
        .collect();
    if free.is_empty() {
        vec![now as f64]
    } else {
        free
    }
}

/// Give a job the lane that frees first: its start, and the lane is busy for `run` more.
pub fn take_lane(free_at: &mut [f64], run: f64, now: i64) -> f64 {
    let (lane, at) = free_at
        .iter()
        .copied()
        .enumerate()
        .min_by(|a, b| a.1.total_cmp(&b.1))
        .unwrap_or((0, now as f64));
    if let Some(l) = free_at.get_mut(lane) {
        *l = at + run;
    }
    at
}

/// Play queued jobs over the lanes, oldest first: each takes the lane that frees first and
/// holds it for its run time at quantile q. Returns (start, run) per job.
pub fn play_queue(
    queued: &[&JobView],
    free_at: &mut [f64],
    times: &RunTimes,
    q: f64,
    now: i64,
) -> Vec<(f64, f64)> {
    queued
        .iter()
        .map(|j| {
            let run = times.run(j, q);
            (take_lane(free_at, run, now), run)
        })
        .collect()
}

/// The queue replayed with `extra_bays` more lanes free at `now` (the target's own bays stay
/// as they are): each waiting job's start at quick, typical and slow run times, plus the waits
/// and the time the queue is done. More bays can only make a start earlier.
pub fn what_if(t: &TargetView, extra_bays: usize, times: &RunTimes, now: i64) -> WhatIf {
    let queued: Vec<&JobView> = t.queue.iter().map(|q| &q.job).collect();
    let play = |q: f64| -> Vec<(f64, f64)> {
        let mut free_at = lanes(t, now, times, q);
        free_at.resize(free_at.len() + extra_bays, now as f64);
        play_queue(&queued, &mut free_at, times, q, now)
    };
    let (typical, quick, slow) = (play(0.5), play(0.25), play(0.75));
    let waits: Vec<Predict> = t
        .queue
        .iter()
        .enumerate()
        .map(|(k, q)| Predict {
            id: q.job.job.id,
            repo: q.job.repo_full.clone(),
            name: q.job.job.name.clone(),
            starts_at: typical[k].0,
            starts_low: quick[k].0.min(typical[k].0),
            starts_high: slow[k].0.max(typical[k].0),
        })
        .collect();
    let mut waited: Vec<f64> = t
        .queue
        .iter()
        .enumerate()
        .filter_map(|(k, q)| {
            q.job
                .job
                .created_at
                .map(|c| typical[k].0 - c as f64)
                .filter(|w| *w >= 0.0)
        })
        .collect();
    waited.sort_by(f64::total_cmp);
    WhatIf {
        waits,
        wait_p50: quantile_sorted(&waited, 0.5),
        wait_p90: quantile_sorted(&waited, 0.9),
        last_start: typical.iter().map(|x| x.0).reduce(f64::max),
        last_finish: typical.iter().map(|x| x.0 + x.1).reduce(f64::max),
    }
}

pub fn views(full: &str, jobs: &[Job]) -> Vec<JobView> {
    let repo = full.rsplit('/').next().unwrap_or(full).to_string();
    jobs.iter()
        .map(|j| JobView {
            repo: repo.clone(),
            repo_full: full.to_string(),
            kind: Kind::of(j),
            job: j.clone(),
        })
        .collect()
}

/// One target's nodes with their bays, and its queue.
fn target_view(
    t: &TargetState,
    all: &[JobView],
    times: &RunTimes,
    history: &[HistoryRecord],
    now: i64,
    from: i64,
    loading: bool,
) -> TargetView {
    let jobs: Vec<&JobView> = all.iter().filter(|j| j.job.target_id == t.id).collect();
    let mut running: Vec<&JobView> = jobs
        .iter()
        .copied()
        .filter(|j| j.kind == Kind::Running)
        .collect();
    running.sort_by_key(|j| j.job.started_at);
    let by_runner: HashMap<&str, &JobView> = running
        .iter()
        .filter_map(|j| Some((j.job.runner.as_deref()?, *j)))
        .collect();
    let mut nodes: Vec<NodeView> = t
        .nodes
        .iter()
        .map(|n| NodeView {
            node: n.clone(),
            slots: node_slots(t, n),
            bays: vec![],
            busy: 0,
            vitals: t
                .vitals
                .clone()
                .filter(|v| v.hostname == n.name || t.nodes.len() == 1),
        })
        .collect();
    let mut waiting = vec![];
    let occupant = |pod: Option<Pod>, job: Option<&JobView>| Bay {
        since: job
            .and_then(|j| j.job.started_at)
            .or(pod.as_ref().and_then(|p| p.started_at)),
        repo: job
            .map(|j| j.repo.clone())
            .or(pod.as_ref().map(|p| p.repo.clone())),
        expected: job.and_then(|j| times.expected(j, 0.5)),
        ghost: job.and_then(|j| best_run(history, &j.repo_full, &j.job)),
        job: job.cloned(),
        pod,
    };
    let mut placed_jobs = std::collections::HashSet::new();
    for pod in t
        .pods
        .iter()
        .filter(|p| p.phase == "Running" || p.phase == "Pending")
    {
        let job = by_runner.get(pod.name.as_str()).copied();
        let bay = occupant(Some(pod.clone()), job);
        match nodes
            .iter_mut()
            .find(|n| Some(&n.node.name) == pod.node.as_ref())
        {
            Some(n) => {
                if let Some(j) = job {
                    placed_jobs.insert(j.job.id);
                }
                n.bays.push(bay);
            }
            None => waiting.push(bay),
        }
    }
    // Running jobs GitHub knows about but whose pod we didn't see: put them where there's room.
    for j in &running {
        if placed_jobs.contains(&j.job.id) {
            continue;
        }
        let idx = nodes
            .iter()
            .position(|n| n.bays.len() < n.slots)
            .or(if nodes.is_empty() { None } else { Some(0) });
        if let Some(i) = idx {
            nodes[i].bays.push(occupant(None, Some(j)));
            placed_jobs.insert(j.job.id);
        }
    }
    for n in &mut nodes {
        n.bays.sort_by_key(|b| b.since.unwrap_or(i64::MAX));
        n.busy = n.bays.len();
        while n.bays.len() < n.slots {
            n.bays.push(Bay::default());
        }
    }
    let bays: Vec<&Bay> = nodes.iter().flat_map(|n| &n.bays).collect();
    let slots = bays.len();

    // Queue, oldest first: each queued job takes the next bay to free up. Played three
    // times, with quick, typical and slow run times, to give each start a range.
    let mut queued: Vec<&JobView> = jobs
        .iter()
        .copied()
        .filter(|j| j.kind == Kind::Queued)
        .collect();
    queued.sort_by_key(|j| j.job.created_at);
    let play = |q: f64| -> Vec<(f64, f64)> {
        let mut free_at: Vec<f64> = if bays.is_empty() {
            vec![now as f64]
        } else {
            bays.iter().map(|b| bay_free_at(b, now, times, q)).collect()
        };
        play_queue(&queued, &mut free_at, times, q, now)
    };
    let (typical, quick, slow) = (play(0.5), play(0.25), play(0.75));
    let queue: Vec<Queued> = queued
        .iter()
        .enumerate()
        .map(|(k, j)| Queued {
            job: (*j).clone(),
            since: j.job.created_at,
            run_ms: typical[k].1,
            starts_at: typical[k].0,
            starts_low: quick[k].0.min(typical[k].0),
            starts_high: slow[k].0.max(typical[k].0),
        })
        .collect();
    let busy: usize = nodes.iter().map(|n| n.busy).sum();
    // A runner pod holding its bay too long, while the data is fresh and the target answers.
    let stuck_bays: Vec<&Bay> = bays
        .iter()
        .copied()
        .filter(|b| {
            b.job.is_none()
                && b.pod.is_some()
                && !loading
                && t.ok
                && b.since.is_some_and(|s| now - s > STUCK_MS)
        })
        .collect();
    // Timeline lanes, one per bay. Each item goes to the lane that freed up first.
    let mut spans: Vec<Span> = jobs
        .iter()
        .filter(|j| j.job.started_at.is_some())
        .map(|j| Span {
            job: Some((*j).clone()),
            start: j.job.started_at.unwrap_or_default(),
            end: j.job.completed_at.unwrap_or(now),
            ..Span::default()
        })
        .filter(|s| s.end >= from && s.end - s.start > 0)
        .collect();
    spans.sort_by_key(|s| s.start);
    let holding: Vec<Span> = bays
        .iter()
        .copied()
        .filter(|b| b.job.is_none() && b.pod.is_some() && b.since.is_some())
        .map(|b| {
            let start = b.since.unwrap_or_default();
            Span {
                pod: b.pod.clone(),
                repo: b.repo.clone(),
                start,
                end: now,
                starting: true,
                stuck: !loading && t.ok && now - start > STUCK_MS,
                ..Span::default()
            }
        })
        .collect();
    let lane_count = slots.max(1);
    let mut lane_ends = vec![i64::MIN; lane_count];
    let mut lanes: Vec<Vec<Span>> = vec![vec![]; lane_count];
    let mut ordered: Vec<Span> = spans.iter().chain(holding.iter()).cloned().collect();
    ordered.sort_by_key(|s| s.start);
    for span in ordered {
        let lane = (0..lane_count).min_by_key(|&i| lane_ends[i]).unwrap_or(0);
        lane_ends[lane] = lane_ends[lane].max(span.end);
        lanes[lane].push(span);
    }
    let stuck = stuck_bays.first().map(|_| Stuck {
        runners: stuck_bays.len(),
        since: stuck_bays
            .iter()
            .filter_map(|b| b.since)
            .min()
            .unwrap_or(now),
        queued: queue.len(),
    });
    TargetView {
        running_count: if nodes.is_empty() {
            running.len()
        } else {
            busy
        },
        target: t.clone(),
        nodes,
        waiting,
        queue,
        slots,
        stuck,
        spans,
        holding,
        lanes,
    }
}

/// The window's numbers: jobs, pass rate, waits, run times, and the share of bay time used.
fn metrics(
    all: &[JobView],
    targets: &[TargetView],
    from: i64,
    window_ms: i64,
    now: i64,
) -> (Metrics, usize) {
    let in_window: Vec<&JobView> = all
        .iter()
        .filter(|j| j.job.created_at.is_some_and(|c| c >= from))
        .collect();
    let done: Vec<&&JobView> = in_window.iter().filter(|j| j.counted()).collect();
    let passed = done.iter().filter(|j| j.kind == Kind::Success).count();
    let waits: Vec<f64> = in_window
        .iter()
        .filter_map(|j| j.wait_ms())
        .filter(|w| *w >= 0)
        .map(|w| w as f64)
        .collect();
    let runs: Vec<f64> = done
        .iter()
        .filter_map(|j| j.run_ms())
        .filter(|r| *r > 0)
        .map(|r| r as f64)
        .collect();
    let total_slots: usize = targets.iter().map(|t| t.slots).sum();
    let busy_ms: f64 = all
    .iter()
    .filter_map(|j| {
        let s = j.job.started_at?;
        let e = j.job.completed_at.unwrap_or(now);
        Some((e - s.max(from)).max(0) as f64)
    })
    .sum::<f64>()
    // A runner pod holding a bay before GitHub gives it a job is bay time too: the page counts it.
    + targets
        .iter()
        .flat_map(|t| t.nodes.iter())
        .flat_map(|n| &n.bays)
        .filter_map(|b| {
            let s = b.since?;
            (b.job.is_none() && b.pod.is_some()).then(|| (now - s.max(from)).max(0) as f64)
        })
        .sum::<f64>();
    let mut waits = waits;
    waits.sort_by(f64::total_cmp);
    let metrics = Metrics {
        jobs: in_window.len(),
        failed: done.len() - passed,
        pass_rate: (!done.is_empty()).then(|| passed as f64 / done.len() as f64),
        wait_p50: quantile_sorted(&waits, 0.5),
        wait_p90: quantile_sorted(&waits, 0.9),
        run_p50: quantile(&runs, 0.5),
        busy: (busy_ms / (window_ms as f64 * total_slots.max(1) as f64)).min(1.0),
        cancelled: in_window
            .iter()
            .filter(|j| j.kind == Kind::Cancelled)
            .count(),
        never_started: in_window
            .iter()
            .filter(|j| j.kind == Kind::Cancelled && j.job.started_at.is_none())
            .count(),
        started: in_window
            .iter()
            .filter(|j| j.job.started_at.is_some())
            .count(),
        waiting: in_window.iter().filter(|j| j.kind == Kind::Queued).count(),
    };

    (metrics, total_slots)
}

/// Per repo: its jobs, the latest one, pass rate and typical waits, split into the active
/// (some job shown) and the quiet.
fn repo_views(all: &[JobView], data: &State) -> (Vec<RepoView>, Vec<RepoView>) {
    let mut by_repo: HashMap<&str, Vec<&JobView>> = HashMap::new();
    for j in all {
        by_repo.entry(j.repo_full.as_str()).or_default().push(j);
    }
    let repos: Vec<RepoView> = data
        .repos
        .iter()
        .map(|r| {
            let full = r.full();
            let js = by_repo.get(full.as_str()).map(Vec::as_slice).unwrap_or(&[]);
            let done: Vec<&JobView> = js.iter().copied().filter(|j| j.counted()).collect();
            let pass = done.iter().filter(|j| j.kind == Kind::Success).count();
            let mut ran: Vec<&JobView> = js
                .iter()
                .copied()
                .filter(|j| j.kind != Kind::Queued)
                .collect();
            ran.sort_by_key(|j| j.kind != Kind::Running);
            let last = ran
                .iter()
                .find(|j| j.job.started_at.is_some())
                .or(ran.first())
                .copied()
                .or_else(|| js.first().copied());
            let run_times: Vec<f64> = done
                .iter()
                .filter_map(|j| j.run_ms())
                .filter(|d| *d > 0)
                .map(|d| d as f64)
                .collect();
            let waits: Vec<f64> = js
                .iter()
                .filter_map(|j| j.wait_ms())
                .filter(|w| *w >= 0)
                .map(|w| w as f64)
                .collect();
            RepoView {
                owner: r.owner.clone(),
                name: r.name.clone(),
                url: r.url.clone(),
                jobs: js.len(),
                running: js.iter().filter(|j| j.kind == Kind::Running).count(),
                queued: js.iter().filter(|j| j.kind == Kind::Queued).count(),
                last: last.cloned(),
                pass_rate: (!done.is_empty()).then(|| pass as f64 / done.len() as f64),
                run_p50: quantile(&run_times, 0.5),
                wait_p50: quantile(&waits, 0.5),
                last_at: js.iter().filter_map(|j| j.job.created_at).max(),
            }
        })
        .collect();
    let (mut active_repos, quiet_repos): (Vec<_>, Vec<_>) =
        repos.into_iter().partition(|r| r.jobs > 0);
    active_repos.sort_by(|a, b| {
        ((b.running + b.queued > 0).cmp(&(a.running + a.queued > 0)))
            .then(b.last_at.cmp(&a.last_at))
    });
    (active_repos, quiet_repos)
}

/// Everything that got a runner or finished, running first, then newest.
fn recent(all: &[JobView]) -> Vec<JobView> {
    let mut recent: Vec<JobView> = all
        .iter()
        .filter(|j| j.kind != Kind::Queued)
        .cloned()
        .collect();
    recent.sort_by_key(|j| {
        (
            j.kind != Kind::Running,
            std::cmp::Reverse(j.job.completed_at.or(j.job.started_at).or(j.job.created_at)),
        )
    });
    recent
}

/// history: finished-job records, which sharpen the run-time estimates.
pub fn build(data: &State, now: i64, window_ms: i64, history: &[HistoryRecord]) -> Model {
    let all: Vec<JobView> = data
        .jobs
        .iter()
        .flat_map(|(full, js)| views(full, js))
        .collect();

    // Stored history has more run times than the runs GitHub still lists, so it comes first.
    let mut times = RunTimes::default();
    let mut in_history = std::collections::HashSet::new();
    for r in history {
        in_history.insert(r.id);
        if let (Some(s), Some(c)) = (r.started, r.completed) {
            let ok = matches!(r.result.as_deref(), Some("success" | "failure"));
            if c > s && ok {
                times.note(
                    r.repo.rsplit('/').next().unwrap_or(&r.repo),
                    &r.name,
                    (c - s) as f64,
                );
            }
        }
    }
    for j in &all {
        if let Some(d) = j
            .run_ms()
            .filter(|d| *d > 0 && j.counted() && !in_history.contains(&j.job.id))
        {
            times.note(&j.repo, &j.job.name, d as f64);
        }
    }
    times.finish();
    let from = now - window_ms;

    // ---- Per target: nodes with bays, and the queue
    let targets: Vec<TargetView> = data
        .targets
        .iter()
        .map(|t| {
            target_view(
                t,
                &all,
                &times,
                history,
                now,
                from,
                data.github.checked_at.is_none(),
            )
        })
        .collect();

    // ---- Metrics for the window, across all targets
    let (metrics, total_slots) = metrics(&all, &targets, from, window_ms, now);

    // ---- Repos
    let (active_repos, quiet_repos) = repo_views(&all, data);

    // ---- Recent: everything that got a runner or finished, running first, then newest.
    let recent = recent(&all);

    // Who is behind the jobs on the wall: every job counts, waiting ones too. Named authors
    // keep their first-seen order on a tie, as the page's Map does.
    let mut authors = AuthorCounts::default();
    let mut authors_named: Vec<NamedAuthor> = vec![];
    for j in &all {
        let author = &j.job.author;
        match author.kind {
            AuthorKind::Human => authors.human += 1,
            AuthorKind::Bot => authors.bot += 1,
            AuthorKind::Agent => authors.agent += 1,
        }
        if author.kind == AuthorKind::Human {
            continue;
        }
        match authors_named
            .iter_mut()
            .find(|n| n.kind == author.kind && n.name == author.name)
        {
            Some(n) => n.jobs += 1,
            None => authors_named.push(NamedAuthor {
                kind: author.kind,
                name: author.name.clone(),
                jobs: 1,
            }),
        }
    }
    authors_named.sort_by_key(|a| std::cmp::Reverse(a.jobs));

    Model {
        running_count: all.iter().filter(|j| j.kind == Kind::Running).count(),
        queue_count: targets.iter().map(|t| t.queue.len()).sum(),
        total_slots,
        stale_jobs: stale_jobs(&all),
        targets,
        metrics,
        authors,
        authors_named,
        active_repos,
        quiet_repos,
        recent,
        times,
    }
}

/// Jobs still waiting or running in a run that a newer run of the same workflow, for the
/// same pull request (or branch), has replaced: their result won't matter.
pub fn stale_jobs(all: &[JobView]) -> usize {
    type LineKey<'a> = (&'a str, Option<u64>, Option<&'a str>, &'a str, &'a str);
    fn key(j: &JobView) -> LineKey<'_> {
        (
            j.repo_full.as_str(),
            j.job.pr,
            j.job.pr.is_none().then_some(j.job.branch.as_str()),
            j.job.workflow.as_str(),
            j.job.event.as_str(),
        )
    }
    let mut newest: HashMap<LineKey<'_>, u64> = HashMap::new();
    for j in all {
        let e = newest.entry(key(j)).or_insert(j.job.run_id);
        *e = (*e).max(j.job.run_id);
    }
    all.iter()
        .filter(|j| {
            matches!(j.kind, Kind::Queued | Kind::Running) && newest[&key(j)] != j.job.run_id
        })
        .count()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn demo_model() {
        let now = 1_796_603_354_000;
        let state = crate::demo::state(now);
        let m = build(&state, now, 6 * 3_600_000, &crate::demo::history(now));
        assert_eq!(m.targets.len(), 1);
        let t = &m.targets[0];
        assert_eq!(t.nodes.len(), 2);
        // 4000m * 0.95 / 1200m -> 3 bays on the Pi, 8000m -> 6 on the NUC.
        assert_eq!(t.nodes[0].slots, 3);
        assert_eq!(t.nodes[1].slots, 6);
        assert_eq!(m.running_count, 3);
        assert_eq!(m.queue_count, 3);
        assert!(t.nodes[0]
            .bays
            .iter()
            .filter(|b| !b.idle())
            .all(|b| b.job.is_some()));
        // Free bays, so every queued job should start right away.
        assert!(t.queue.iter().all(|q| q.starts_at <= now as f64 + 1.0));
        assert_eq!(m.active_repos.len(), 3);
        assert!(m.metrics.pass_rate.is_some());
        assert_eq!(m.recent[0].kind, Kind::Running);
    }

    #[test]
    fn author_counts_and_names() {
        let now = 1_796_603_354_000;
        let mut state = crate::demo::state(now);
        let target_id = state.targets[0].id.clone();
        let author = |kind, name: &str| crate::authors::Author {
            kind,
            name: name.into(),
            login: name.to_lowercase(),
        };
        let job = |id: u64, author| Job {
            id,
            name: "build".into(),
            target_id: target_id.clone(),
            author,
            ..Job::default()
        };
        state.jobs = [(
            "acme/api".to_string(),
            vec![
                job(1, author(AuthorKind::Human, "dev")),
                job(2, author(AuthorKind::Human, "nir")),
                job(3, author(AuthorKind::Agent, "Claude")),
                job(4, author(AuthorKind::Agent, "Claude")),
                job(5, author(AuthorKind::Bot, "Renovate")),
                job(6, author(AuthorKind::Agent, "Copilot")),
            ],
        )]
        .into_iter()
        .collect();
        let m = build(&state, now, 6 * 3_600_000, &[]);
        assert_eq!(
            m.authors,
            AuthorCounts {
                human: 2,
                bot: 1,
                agent: 3
            }
        );
        assert_eq!(
            m.authors_named,
            vec![
                NamedAuthor {
                    kind: AuthorKind::Agent,
                    name: "Claude".into(),
                    jobs: 2
                },
                NamedAuthor {
                    kind: AuthorKind::Bot,
                    name: "Renovate".into(),
                    jobs: 1
                },
                NamedAuthor {
                    kind: AuthorKind::Agent,
                    name: "Copilot".into(),
                    jobs: 1
                },
            ]
        );
    }

    /// One busy bay and three queued jobs, so the queue has to wait for it.
    fn busy_state(now: i64) -> State {
        let cfg = crate::config::Target {
            id: "t".into(),
            name: "Pi".into(),
            source: "ssh".into(),
            hosts: vec![],
            repos: vec![],
            group: String::new(),
            instance: false,
            host: String::new(),
            label: "pi-k3s".into(),
            slots_per_node: Some(1),
            enabled: true,
        };
        let mut t = crate::poller::blank_target(&cfg, None);
        t.ok = true;
        t.nodes = vec![Node {
            name: "n".into(),
            cpu_m: 4000.0,
            mem: 0.0,
            ready: true,
            control: false,
            arch: None,
            schedulable: true,
            usage: None,
            slots_fixed: None,
            runner: false,
        }];
        let job = |id: u64, status: &str, created: i64, started: Option<i64>| Job {
            id,
            name: format!("job {id}"),
            target_id: "t".into(),
            status: status.into(),
            created_at: Some(created),
            started_at: started,
            ..Job::default()
        };
        let mut jobs = std::collections::BTreeMap::new();
        jobs.insert(
            "acme/api".to_string(),
            vec![
                job(1, "in_progress", now - 10 * 60_000, Some(now - 9 * 60_000)),
                job(2, "queued", now - 4 * 60_000, None),
                job(3, "queued", now - 3 * 60_000, None),
                job(4, "queued", now - 2 * 60_000, None),
            ],
        );
        State {
            targets: vec![t],
            jobs,
            ..State::default()
        }
    }

    #[test]
    fn what_if_replays_the_queue() {
        let now = 1_796_603_354_000;
        let state = busy_state(now);
        let m = build(&state, now, 6 * 3_600_000, &[]);
        let t = &m.targets[0];
        assert_eq!(t.queue.len(), 3);
        let w = what_if(t, 1, &m.times, now);
        assert_eq!(w.waits.len(), t.queue.len());
        for (p, q) in w.waits.iter().zip(&t.queue) {
            assert_eq!(p.id, q.job.job.id);
            assert_eq!(p.repo, q.job.repo_full);
            assert_eq!(p.name, q.job.job.name);
            assert!(p.starts_low <= p.starts_at && p.starts_at <= p.starts_high);
        }
        // The busy bay frees in a minute; the extra bay starts the first job now. With two
        // lanes the three 10-minute jobs start at now, now+1m and now+10m.
        assert_eq!(w.waits[0].starts_at, now as f64);
        assert_eq!(w.waits[2].starts_at, (now + 10 * 60_000) as f64);
        // Waits (start - created): 4m, 4m and 12m.
        assert_eq!(w.wait_p50, Some(4.0 * 60_000.0));
        assert_eq!(w.wait_p90, Some(12.0 * 60_000.0));
        assert_eq!(w.last_start, Some((now + 10 * 60_000) as f64));
        assert_eq!(w.last_finish, Some((now + 20 * 60_000) as f64));
    }

    #[test]
    fn more_bays_never_make_a_start_later() {
        let now = 1_796_603_354_000;
        let state = busy_state(now);
        let m = build(&state, now, 6 * 3_600_000, &[]);
        let t = &m.targets[0];
        let mut last = what_if(t, 0, &m.times, now);
        for extra in 1..=4 {
            let w = what_if(t, extra, &m.times, now);
            for (a, b) in last.waits.iter().zip(&w.waits) {
                assert!(b.starts_at <= a.starts_at, "{extra} bays, job {}", b.id);
                assert!(b.starts_low <= a.starts_low, "{extra} bays, job {}", b.id);
                assert!(b.starts_high <= a.starts_high, "{extra} bays, job {}", b.id);
            }
            assert!(w.wait_p50 <= last.wait_p50);
            assert!(w.wait_p90 <= last.wait_p90);
            assert!(w.last_finish <= last.last_finish);
            last = w;
        }
    }

    #[test]
    fn no_extra_bays_is_the_queue() {
        let now = 1_796_603_354_000;
        let state = crate::demo::state(now);
        let m = build(&state, now, 6 * 3_600_000, &crate::demo::history(now));
        for t in &m.targets {
            let w = what_if(t, 0, &m.times, now);
            assert_eq!(w.waits.len(), t.queue.len());
            for (p, q) in w.waits.iter().zip(&t.queue) {
                assert_eq!(p.id, q.job.job.id);
                assert!((p.starts_at - q.starts_at).abs() < 1e-9);
                assert!((p.starts_low - q.starts_low).abs() < 1e-9);
                assert!((p.starts_high - q.starts_high).abs() < 1e-9);
            }
            let mut waited: Vec<f64> = t
                .queue
                .iter()
                .filter_map(|q| q.job.job.created_at.map(|c| q.starts_at - c as f64))
                .collect();
            waited.sort_by(f64::total_cmp);
            assert_eq!(w.wait_p50, quantile_sorted(&waited, 0.5));
            assert_eq!(w.wait_p90, quantile_sorted(&waited, 0.9));
            assert_eq!(
                w.last_start,
                t.queue.iter().map(|q| q.starts_at).reduce(f64::max)
            );
            assert_eq!(
                w.last_finish,
                t.queue
                    .iter()
                    .map(|q| q.starts_at + q.run_ms)
                    .reduce(f64::max)
            );
        }
    }

    #[test]
    fn kinds() {
        let mut j = crate::demo::state(0).jobs["acme/api"][0].clone();
        j.status = "completed".into();
        j.conclusion = Some("timed_out".into());
        assert_eq!(Kind::of(&j), Kind::Failure);
        j.conclusion = Some("cancelled".into());
        assert_eq!(Kind::of(&j), Kind::Cancelled);
        // Counting follows the page: completed, but not skipped or cancelled.
        j.conclusion = Some("neutral".into());
        assert!(views("acme/api", std::slice::from_ref(&j))[0].counted());
        j.conclusion = Some("skipped".into());
        assert!(!views("acme/api", &[j])[0].counted());
    }

    #[test]
    fn bay_math_matches_the_page() {
        let cases: Vec<serde_json::Value> =
            serde_json::from_str(include_str!("../../../test/fixtures/bays.json")).unwrap();
        let cfg = crate::config::Target {
            id: "t".into(),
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
        for c in cases {
            let mut t = crate::poller::blank_target(&cfg, None);
            t.runner_cpu_m = c["runnerCpuM"].as_f64().unwrap();
            t.slots_per_node = c["slotsPerNode"].as_u64().map(|n| n as u32);
            let n = Node {
                name: "n".into(),
                cpu_m: c["cpuM"].as_f64().unwrap(),
                mem: 0.0,
                ready: c["ready"].as_bool().unwrap(),
                control: false,
                arch: None,
                schedulable: c["schedulable"].as_bool().unwrap(),
                usage: None,
                slots_fixed: None,
                runner: false,
            };
            assert_eq!(
                node_slots(&t, &n),
                c["want"].as_u64().unwrap() as usize,
                "{c}"
            );
        }
    }

    #[test]
    fn a_plain_runner_node_has_one_bay() {
        let cfg = crate::config::Target {
            id: "t".into(),
            name: "GitLab".into(),
            source: "gitlab".into(),
            hosts: vec![],
            repos: vec!["group/app".into()],
            group: String::new(),
            instance: false,
            host: String::new(),
            label: "gl-runner".into(),
            slots_per_node: Some(8),
            enabled: true,
        };
        let t = crate::poller::blank_target(&cfg, None);
        let n = Node {
            name: "runner-1".into(),
            cpu_m: 4000.0,
            mem: 0.0,
            ready: true,
            control: false,
            arch: None,
            schedulable: true,
            usage: None,
            slots_fixed: Some(1),
            runner: true,
        };
        assert_eq!(node_slots(&t, &n), 1, "a runner runs one job at a time");
        let mut offline = n.clone();
        offline.ready = false;
        assert_eq!(node_slots(&t, &offline), 0);
    }

    #[test]
    fn model_summary_matches_the_page() {
        let c: serde_json::Value =
            serde_json::from_str(include_str!("../../../test/fixtures/model-summary.json"))
                .unwrap();
        let now = c["now"].as_i64().unwrap();
        let cfg = crate::config::Target {
            id: "t1".into(),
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
        let mut t = crate::poller::blank_target(&cfg, None);
        crate::poller::apply_snapshot(&mut t, "pi", &c["snapshot"], now).unwrap();
        // The second target is down: no nodes, pods or repos, just an error and when it was checked.
        let d = &c["downTarget"];
        let down_cfg = crate::config::Target {
            id: d["id"].as_str().unwrap().into(),
            name: d["name"].as_str().unwrap().into(),
            source: d["source"].as_str().unwrap().into(),
            hosts: vec![],
            repos: vec![],
            group: String::new(),
            instance: false,
            host: String::new(),
            label: d["label"].as_str().unwrap().into(),
            slots_per_node: d["slotsPerNode"].as_u64().map(|n| n as u32),
            enabled: d["enabled"].as_bool().unwrap(),
        };
        let mut down = crate::poller::blank_target(&down_cfg, None);
        down.ok = d["ok"].as_bool().unwrap();
        down.error = d["error"].as_str().map(String::from);
        down.checked_at = d["checkedAt"].as_i64();
        // The fixture's jobs are in the page's shape (ISO times): turn them into the core's.
        let mut jobs = std::collections::BTreeMap::new();
        if let Some(map) = c["jobs"].as_object() {
            for (full, list) in map {
                let mut out = Vec::new();
                for j in list.as_array().into_iter().flatten() {
                    let mut j = j.clone();
                    for k in ["createdAt", "startedAt", "completedAt"] {
                        if let Some(s) = j[k].as_str() {
                            j[k] = serde_json::json!(crate::poller::parse_time(s));
                        }
                    }
                    out.push(serde_json::from_value::<Job>(j).unwrap());
                }
                jobs.insert(full.clone(), out);
            }
        }
        let state = State {
            targets: vec![t.clone(), down],
            repos: t.repos.clone(),
            jobs,
            // The page's fixture was built with fresh data, so a stuck runner counts.
            github: crate::poller::GithubState {
                checked_at: Some(now),
                ..Default::default()
            },
        };
        // History in the page's shape: branch and step times included.
        let history: Vec<HistoryRecord> =
            serde_json::from_value(c["history"].clone()).unwrap_or_default();
        let m = build(&state, now, c["windowMs"].as_i64().unwrap(), &history);
        let e = &c["expect"];
        let want = |k: &str| e[k].as_u64().unwrap() as usize;
        assert_eq!(m.total_slots, want("totalSlots"));
        assert_eq!(m.running_count, want("runningCount"));
        assert_eq!(m.queue_count, want("queueCount"));
        assert!((m.metrics.busy - e["busy"].as_f64().unwrap()).abs() < 1e-12);
        assert_eq!(
            m.targets
                .iter()
                .map(|t| (
                    t.target.checked_at,
                    t.target.error.clone(),
                    t.target.host.clone()
                ))
                .collect::<Vec<_>>(),
            e["targetState"]
                .as_array()
                .unwrap()
                .iter()
                .map(|x| (
                    x[0].as_i64(),
                    x[1].as_str().map(String::from),
                    x[2].as_str().map(String::from)
                ))
                .collect::<Vec<_>>()
        );
        // Nothing is in flight in the fixture: both targets are between asks.
        assert_eq!(
            m.targets
                .iter()
                .map(|t| t.target.asked_at)
                .collect::<Vec<_>>(),
            e["targetAskedAt"]
                .as_array()
                .unwrap()
                .iter()
                .map(|x| x.as_i64())
                .collect::<Vec<_>>()
        );
        let a = &e["authors"];
        assert_eq!(m.authors.human, a["human"].as_u64().unwrap() as usize);
        assert_eq!(m.authors.bot, a["bot"].as_u64().unwrap() as usize);
        assert_eq!(m.authors.agent, a["agent"].as_u64().unwrap() as usize);
        let named: Vec<(&str, &str, usize)> = m
            .authors_named
            .iter()
            .map(|n| {
                let kind = match n.kind {
                    AuthorKind::Human => "human",
                    AuthorKind::Bot => "bot",
                    AuthorKind::Agent => "agent",
                };
                (kind, n.name.as_str(), n.jobs)
            })
            .collect();
        let want_named: Vec<(&str, &str, usize)> = e["authorsNamed"]
            .as_array()
            .unwrap()
            .iter()
            .map(|n| {
                (
                    n[0].as_str().unwrap(),
                    n[1].as_str().unwrap(),
                    n[2].as_u64().unwrap() as usize,
                )
            })
            .collect();
        assert_eq!(named, want_named);
        let cpu: Vec<(Option<f64>, Option<u32>)> = m
            .targets
            .iter()
            .map(|t| {
                (
                    t.target
                        .runner_cpu_m
                        .is_finite()
                        .then_some(t.target.runner_cpu_m),
                    t.target.slots_per_node,
                )
            })
            .collect();
        let want_cpu: Vec<(Option<f64>, Option<u32>)> = e["targetCpu"]
            .as_array()
            .unwrap()
            .iter()
            .map(|x| (x[0].as_f64(), x[1].as_u64().map(|n| n as u32)))
            .collect();
        assert_eq!(cpu, want_cpu);
        type Req = (String, Option<f64>, Option<f64>);
        let reqs: Vec<Vec<Req>> = m
            .targets
            .iter()
            .map(|t| {
                t.target
                    .runner_requests
                    .iter()
                    .map(|q| (q.repo.clone(), q.cpu_m, q.mem))
                    .collect()
            })
            .collect();
        let want_reqs: Vec<Vec<Req>> = e["targetRequests"]
            .as_array()
            .unwrap()
            .iter()
            .map(|t| {
                t.as_array()
                    .unwrap()
                    .iter()
                    .map(|q| {
                        (
                            q[0].as_str().unwrap().to_string(),
                            q[1].as_f64(),
                            q[2].as_f64(),
                        )
                    })
                    .collect()
            })
            .collect();
        assert_eq!(reqs, want_reqs);
        let pods: Vec<Vec<(String, String, Option<String>)>> = m
            .targets
            .iter()
            .map(|t| {
                t.target
                    .pods
                    .iter()
                    .map(|p| (p.name.clone(), p.phase.clone(), p.node.clone()))
                    .collect()
            })
            .collect();
        let want_pods: Vec<Vec<(String, String, Option<String>)>> = e["targetPods"]
            .as_array()
            .unwrap()
            .iter()
            .map(|t| {
                t.as_array()
                    .unwrap()
                    .iter()
                    .map(|p| {
                        (
                            p[0].as_str().unwrap().to_string(),
                            p[1].as_str().unwrap().to_string(),
                            p[2].as_str().map(String::from),
                        )
                    })
                    .collect()
            })
            .collect();
        assert_eq!(pods, want_pods);
        let pod_times: Vec<Vec<Option<i64>>> = m
            .targets
            .iter()
            .map(|t| t.target.pods.iter().map(|p| p.started_at).collect())
            .collect();
        let want_times: Vec<Vec<Option<i64>>> = e["podStarted"]
            .as_array()
            .unwrap()
            .iter()
            .map(|t| t.as_array().unwrap().iter().map(|x| x.as_i64()).collect())
            .collect();
        assert_eq!(pod_times, want_times);
        let pod_usage: Vec<Vec<Option<(f64, f64)>>> = m
            .targets
            .iter()
            .map(|t| {
                t.target
                    .pods
                    .iter()
                    .map(|p| p.usage.as_ref().map(|u| (u.cpu_m, u.mem)))
                    .collect()
            })
            .collect();
        let want_usage: Vec<Vec<Option<(f64, f64)>>> = e["podUsage"]
            .as_array()
            .unwrap()
            .iter()
            .map(|t| {
                t.as_array()
                    .unwrap()
                    .iter()
                    .map(|u| {
                        u.as_array()
                            .map(|v| (v[0].as_f64().unwrap(), v[1].as_f64().unwrap()))
                    })
                    .collect()
            })
            .collect();
        assert_eq!(pod_usage, want_usage);
        let where_: Vec<Vec<(String, String)>> = m
            .targets
            .iter()
            .map(|t| {
                t.target
                    .pods
                    .iter()
                    .map(|p| (p.repo.clone(), p.namespace.clone()))
                    .collect()
            })
            .collect();
        let want_where: Vec<Vec<(String, String)>> = e["podWhere"]
            .as_array()
            .unwrap()
            .iter()
            .map(|t| {
                t.as_array()
                    .unwrap()
                    .iter()
                    .map(|p| {
                        (
                            p[0].as_str().unwrap().to_string(),
                            p[1].as_str().unwrap().to_string(),
                        )
                    })
                    .collect()
            })
            .collect();
        assert_eq!(where_, want_where);
        let target_repos: Vec<Vec<(String, String, String)>> = m
            .targets
            .iter()
            .map(|t| {
                t.target
                    .repos
                    .iter()
                    .map(|r| (r.owner.clone(), r.name.clone(), r.url.clone()))
                    .collect()
            })
            .collect();
        let want_target_repos: Vec<Vec<(String, String, String)>> = e["targetRepos"]
            .as_array()
            .unwrap()
            .iter()
            .map(|t| {
                t.as_array()
                    .unwrap()
                    .iter()
                    .map(|r| {
                        (
                            r[0].as_str().unwrap().to_string(),
                            r[1].as_str().unwrap().to_string(),
                            r[2].as_str().unwrap().to_string(),
                        )
                    })
                    .collect()
            })
            .collect();
        assert_eq!(target_repos, want_target_repos);
        let target_vitals: Vec<Option<(String, f64, f64)>> = m
            .targets
            .iter()
            .map(|t| {
                t.target
                    .vitals
                    .as_ref()
                    .map(|v| (v.hostname.clone(), v.load, v.cpus))
            })
            .collect();
        let want_target_vitals: Vec<Option<(String, f64, f64)>> = e["targetVitals"]
            .as_array()
            .unwrap()
            .iter()
            .map(|v| {
                v.as_array().map(|x| {
                    (
                        x[0].as_str().unwrap().to_string(),
                        x[1].as_f64().unwrap(),
                        x[2].as_f64().unwrap(),
                    )
                })
            })
            .collect();
        assert_eq!(target_vitals, want_target_vitals);
        assert_eq!(
            m.targets
                .iter()
                .map(|t| t.target.hosts.clone())
                .collect::<Vec<_>>(),
            e["targetHosts"]
                .as_array()
                .unwrap()
                .iter()
                .map(|h| h
                    .as_array()
                    .unwrap()
                    .iter()
                    .map(|x| x.as_str().unwrap().to_string())
                    .collect::<Vec<_>>())
                .collect::<Vec<_>>()
        );
        assert_eq!(
            m.targets.iter().map(|t| t.slots).collect::<Vec<_>>(),
            e["targetSlots"]
                .as_array()
                .unwrap()
                .iter()
                .map(|x| x.as_u64().unwrap() as usize)
                .collect::<Vec<_>>()
        );
        assert_eq!(
            m.targets
                .iter()
                .map(|t| t.running_count)
                .collect::<Vec<_>>(),
            e["targetRunning"]
                .as_array()
                .unwrap()
                .iter()
                .map(|x| x.as_u64().unwrap() as usize)
                .collect::<Vec<_>>()
        );
        // The down target offers nothing, and says so: no slots, runners, queue or waiting,
        // no nodes or lane items, the error and check time from targetState, and no stuck runners.
        let down = &m.targets[1];
        let want_down = &e["targetState"][1];
        assert_eq!(down.slots, 0, "down target: no slots");
        assert_eq!(down.running_count, 0, "down target: nothing running");
        assert_eq!(down.queue.len(), 0, "down target: nothing queued");
        assert_eq!(down.waiting.len(), 0, "down target: nothing waiting");
        assert!(down.nodes.is_empty(), "down target: no nodes");
        assert!(
            down.lanes.iter().all(|l| l.is_empty()),
            "down target: no lane items"
        );
        assert_eq!(down.target.checked_at, want_down[0].as_i64());
        assert_eq!(down.target.error.as_deref(), want_down[1].as_str());
        assert!(down.stuck.is_none(), "down target: no stuck runners");
        assert_eq!(m.active_repos.len(), want("activeRepos"));
        let nodes: Vec<Vec<(String, usize, usize, bool)>> = m
            .targets
            .iter()
            .map(|t| {
                t.nodes
                    .iter()
                    .map(|n| (n.node.name.clone(), n.slots, n.busy, n.node.ready))
                    .collect()
            })
            .collect();
        let want_nodes: Vec<Vec<(String, usize, usize, bool)>> = e["nodes"]
            .as_array()
            .unwrap()
            .iter()
            .map(|t| {
                t.as_array()
                    .unwrap()
                    .iter()
                    .map(|n| {
                        (
                            n[0].as_str().unwrap().to_string(),
                            n[1].as_u64().unwrap() as usize,
                            n[2].as_u64().unwrap() as usize,
                            n[3].as_bool().unwrap(),
                        )
                    })
                    .collect()
            })
            .collect();
        assert_eq!(nodes, want_nodes);
        let arch: Vec<Vec<Option<&str>>> = m
            .targets
            .iter()
            .map(|t| t.nodes.iter().map(|n| n.node.arch.as_deref()).collect())
            .collect();
        let want_arch: Vec<Vec<Option<&str>>> = e["nodeArch"]
            .as_array()
            .unwrap()
            .iter()
            .map(|t| t.as_array().unwrap().iter().map(|a| a.as_str()).collect())
            .collect();
        assert_eq!(arch, want_arch);
        let flags: Vec<Vec<(bool, bool)>> = m
            .targets
            .iter()
            .map(|t| {
                t.nodes
                    .iter()
                    .map(|n| (n.node.control, n.node.schedulable))
                    .collect()
            })
            .collect();
        let want_flags: Vec<Vec<(bool, bool)>> = e["nodeFlags"]
            .as_array()
            .unwrap()
            .iter()
            .map(|t| {
                t.as_array()
                    .unwrap()
                    .iter()
                    .map(|f| (f[0].as_bool().unwrap(), f[1].as_bool().unwrap()))
                    .collect()
            })
            .collect();
        assert_eq!(flags, want_flags);
        let order: Vec<Vec<Vec<String>>> = m
            .targets
            .iter()
            .map(|t| {
                t.nodes
                    .iter()
                    .map(|n| {
                        n.bays
                            .iter()
                            .map(|b| {
                                b.job
                                    .as_ref()
                                    .map(|j| format!("job:{}", j.job.id))
                                    .or_else(|| b.pod.as_ref().map(|p| format!("pod:{}", p.name)))
                                    .unwrap_or_else(|| "free".into())
                            })
                            .collect()
                    })
                    .collect()
            })
            .collect();
        let want_order: Vec<Vec<Vec<String>>> = e["bayOrder"]
            .as_array()
            .unwrap()
            .iter()
            .map(|t| {
                t.as_array()
                    .unwrap()
                    .iter()
                    .map(|n| {
                        n.as_array()
                            .unwrap()
                            .iter()
                            .map(|b| b.as_str().unwrap().to_string())
                            .collect()
                    })
                    .collect()
            })
            .collect();
        assert_eq!(order, want_order);
        let usage: Vec<Vec<Option<(i64, i64)>>> = m
            .targets
            .iter()
            .map(|t| {
                t.nodes
                    .iter()
                    .map(|n| {
                        n.node
                            .usage
                            .as_ref()
                            .map(|u| (u.cpu_m.round() as i64, u.mem.round() as i64))
                    })
                    .collect()
            })
            .collect();
        let want_usage: Vec<Vec<Option<(i64, i64)>>> = e["nodeUsage"]
            .as_array()
            .unwrap()
            .iter()
            .map(|t| {
                t.as_array()
                    .unwrap()
                    .iter()
                    .map(|u| {
                        u.as_array()
                            .map(|v| (v[0].as_i64().unwrap(), v[1].as_i64().unwrap()))
                    })
                    .collect()
            })
            .collect();
        assert_eq!(usage, want_usage);
        let vitals: Vec<Vec<Option<(String, f64, f64)>>> = m
            .targets
            .iter()
            .map(|t| {
                t.nodes
                    .iter()
                    .map(|n| {
                        n.vitals
                            .as_ref()
                            .map(|v| (v.hostname.clone(), v.load, v.cpus))
                    })
                    .collect()
            })
            .collect();
        let want_vitals: Vec<Vec<Option<(String, f64, f64)>>> = e["nodeVitals"]
            .as_array()
            .unwrap()
            .iter()
            .map(|t| {
                t.as_array()
                    .unwrap()
                    .iter()
                    .map(|n| {
                        n.as_array().map(|v| {
                            (
                                v[0].as_str().unwrap().to_string(),
                                v[1].as_f64().unwrap(),
                                v[2].as_f64().unwrap(),
                            )
                        })
                    })
                    .collect()
            })
            .collect();
        assert_eq!(vitals, want_vitals);
        assert_eq!(
            m.quiet_repos
                .iter()
                .map(|r| r.name.as_str())
                .collect::<Vec<_>>(),
            e["quietRepos"]
                .as_array()
                .unwrap()
                .iter()
                .map(|x| x.as_str().unwrap())
                .collect::<Vec<_>>()
        );
        assert_eq!(m.stale_jobs, want("staleJobs"));
        let stuck = m.targets[0].stuck.as_ref().expect("a stuck runner");
        let want_stuck = &e["stuck"][0];
        assert_eq!(
            stuck.runners,
            want_stuck["runners"].as_u64().unwrap() as usize
        );
        assert_eq!(stuck.since, want_stuck["since"].as_i64().unwrap());
        assert_eq!(
            stuck.queued,
            want_stuck["queued"].as_u64().unwrap() as usize
        );
        let spans: Vec<&Span> = m.targets.iter().flat_map(|t| &t.spans).collect();
        let want_spans = e["spans"].as_array().unwrap();
        assert_eq!(spans.len(), want_spans.len());
        for (s, w) in spans.iter().zip(want_spans) {
            assert_eq!(s.start, w[0].as_i64().unwrap());
            assert_eq!(s.end, w[1].as_i64().unwrap());
            assert_eq!(s.job.as_ref().unwrap().job.id, w[2].as_u64().unwrap());
        }
        let muted: Vec<bool> = m
            .targets
            .iter()
            .flat_map(|t| &t.spans)
            .map(|s| s.muted)
            .collect();
        let want_muted: Vec<bool> = e["spansMuted"]
            .as_array()
            .unwrap()
            .iter()
            .map(|x| x.as_bool().unwrap())
            .collect();
        assert_eq!(muted, want_muted);
        let span_names: Vec<&str> = m
            .targets
            .iter()
            .flat_map(|t| &t.spans)
            .map(|s| s.job.as_ref().unwrap().job.name.as_str())
            .collect();
        let want_names: Vec<&str> = e["spanNames"]
            .as_array()
            .unwrap()
            .iter()
            .map(|x| x.as_str().unwrap())
            .collect();
        assert_eq!(span_names, want_names);
        let holding_flags: Vec<(bool, bool)> = m
            .targets
            .iter()
            .flat_map(|t| &t.holding)
            .map(|s| (s.starting, s.stuck))
            .collect();
        let want_flags: Vec<(bool, bool)> = e["holdingFlags"]
            .as_array()
            .unwrap()
            .iter()
            .map(|x| (x[0].as_bool().unwrap(), x[1].as_bool().unwrap()))
            .collect();
        assert_eq!(holding_flags, want_flags);
        let holding: Vec<&Span> = m.targets.iter().flat_map(|t| &t.holding).collect();
        let want_holding = e["holding"].as_array().unwrap();
        assert_eq!(holding.len(), want_holding.len());
        for (s, w) in holding.iter().zip(want_holding) {
            assert_eq!(s.start, w[0].as_i64().unwrap());
            assert_eq!(s.end, w[1].as_i64().unwrap());
            assert_eq!(s.pod.as_ref().unwrap().name, w[2].as_str().unwrap());
            assert_eq!(s.repo.as_deref(), w[3].as_str());
        }
        let lanes: Vec<Vec<usize>> = m
            .targets
            .iter()
            .map(|t| t.lanes.iter().map(|l| l.len()).collect())
            .collect();
        let want_lanes: Vec<Vec<usize>> = e["laneCounts"]
            .as_array()
            .unwrap()
            .iter()
            .map(|t| {
                t.as_array()
                    .unwrap()
                    .iter()
                    .map(|x| x.as_u64().unwrap() as usize)
                    .collect()
            })
            .collect();
        assert_eq!(lanes, want_lanes);
        let lane_items: Vec<Vec<Vec<[i64; 2]>>> = m
            .targets
            .iter()
            .map(|t| {
                t.lanes
                    .iter()
                    .map(|l| l.iter().map(|s| [s.start, s.end]).collect())
                    .collect()
            })
            .collect();
        let want_items: Vec<Vec<Vec<[i64; 2]>>> = e["laneItems"]
            .as_array()
            .unwrap()
            .iter()
            .map(|t| {
                t.as_array()
                    .unwrap()
                    .iter()
                    .map(|l| {
                        l.as_array()
                            .unwrap()
                            .iter()
                            .map(|s| [s[0].as_i64().unwrap(), s[1].as_i64().unwrap()])
                            .collect()
                    })
                    .collect()
            })
            .collect();
        assert_eq!(lane_items, want_items);
        let bays: Vec<&Bay> = m
            .targets
            .iter()
            .flat_map(|t| &t.nodes)
            .flat_map(|n| &n.bays)
            .filter(|b| b.job.is_some() || b.pod.is_some())
            .collect();
        let want_bays = e["bays"].as_array().unwrap();
        let want_expected = e["bayExpected"].as_array().unwrap();
        for (b, w) in bays.iter().zip(want_expected) {
            assert_eq!(b.expected, w.as_f64(), "expected time");
        }
        assert_eq!(bays.len(), want_bays.len());
        for (b, w) in bays.iter().zip(want_bays) {
            assert_eq!(b.job.as_ref().map(|j| j.job.id), w["job"].as_u64());
            assert_eq!(
                b.job.as_ref().map(|j| j.job.name.as_str()),
                w["name"].as_str()
            );
            assert_eq!(b.pod.as_ref().map(|p| p.name.as_str()), w["pod"].as_str());
            assert_eq!(b.since, w["since"].as_i64());
            assert_eq!(b.repo.as_deref(), w["repo"].as_str());
            let want_ghost = w["ghost"]
                .as_array()
                .map(|g| (g[0].as_u64().unwrap(), g[1].as_i64().unwrap()));
            assert_eq!(b.ghost.as_ref().map(|g| (g.id, g.ms)), want_ghost);
        }
        let waiting: Vec<(Option<String>, Option<String>, Option<i64>)> = m
            .targets
            .iter()
            .flat_map(|t| &t.waiting)
            .map(|b| {
                (
                    b.pod.as_ref().map(|p| p.name.clone()),
                    b.repo.clone(),
                    b.since,
                )
            })
            .collect();
        let want_waiting: Vec<(Option<String>, Option<String>, Option<i64>)> = e["waitingContents"]
            .as_array()
            .unwrap()
            .iter()
            .map(|w| {
                (
                    w[0].as_str().map(String::from),
                    w[1].as_str().map(String::from),
                    w[2].as_i64(),
                )
            })
            .collect();
        assert_eq!(waiting, want_waiting);
        assert_eq!(
            m.targets
                .iter()
                .map(|t| t.waiting.len())
                .collect::<Vec<_>>(),
            e["targetWaiting"]
                .as_array()
                .unwrap()
                .iter()
                .map(|x| x.as_u64().unwrap() as usize)
                .collect::<Vec<_>>()
        );
        assert_eq!(
            m.targets.iter().map(|t| t.queue.len()).collect::<Vec<_>>(),
            e["targetQueue"]
                .as_array()
                .unwrap()
                .iter()
                .map(|x| x.as_u64().unwrap() as usize)
                .collect::<Vec<_>>()
        );
        assert_eq!(
            m.metrics.jobs,
            e["metrics"]["jobs"].as_u64().unwrap() as usize
        );
        assert_eq!(
            m.metrics.failed,
            e["metrics"]["failed"].as_u64().unwrap() as usize
        );
        assert_eq!(m.metrics.pass_rate, e["metrics"]["passRate"].as_f64());
        assert_eq!(m.metrics.wait_p50, e["metrics"]["waitP50"].as_f64());
        assert_eq!(m.metrics.wait_p90, e["metrics"]["waitP90"].as_f64());
        assert_eq!(m.metrics.run_p50, e["metrics"]["runP50"].as_f64());
        for (got, key) in [
            (m.metrics.cancelled, "cancelled"),
            (m.metrics.never_started, "neverStarted"),
            (m.metrics.started, "started"),
            (m.metrics.waiting, "waiting"),
        ] {
            assert_eq!(got, e["metrics"][key].as_u64().unwrap() as usize, "{key}");
        }
        let queue: Vec<&Queued> = m.targets.iter().flat_map(|t| t.queue.iter()).collect();
        let want_queue = e["queue"].as_array().unwrap();
        assert_eq!(queue.len(), want_queue.len());
        for (q, w) in queue.iter().zip(want_queue) {
            for (got, key) in [
                (q.starts_at, "startsAt"),
                (q.starts_low, "startsLow"),
                (q.starts_high, "startsHigh"),
            ] {
                let want = w[key].as_f64().unwrap();
                assert!((got - want).abs() < 1e-6, "{key}: {got} vs {want}");
            }
        }
        let queue_job: Vec<u64> = m
            .targets
            .iter()
            .flat_map(|t| t.queue.iter().map(|q| q.job.job.id))
            .collect();
        let want_job: Vec<u64> = e["queueJob"]
            .as_array()
            .unwrap()
            .iter()
            .map(|x| x.as_u64().unwrap())
            .collect();
        assert_eq!(queue_job, want_job);
        let queue_info: Vec<(String, String)> = m
            .targets
            .iter()
            .flat_map(|t| {
                t.queue
                    .iter()
                    .map(|q| (q.job.job.name.clone(), q.job.job.status.clone()))
            })
            .collect();
        let want_info: Vec<(String, String)> = e["queueInfo"]
            .as_array()
            .unwrap()
            .iter()
            .map(|x| {
                (
                    x[0].as_str().unwrap().to_string(),
                    x[1].as_str().unwrap().to_string(),
                )
            })
            .collect();
        assert_eq!(queue_info, want_info);
        let queue_since: Vec<Option<i64>> = m
            .targets
            .iter()
            .flat_map(|t| t.queue.iter().map(|q| q.since))
            .collect();
        let want_since: Vec<Option<i64>> = e["queueSince"]
            .as_array()
            .unwrap()
            .iter()
            .map(|x| x.as_i64())
            .collect();
        assert_eq!(queue_since, want_since);
        let queue_run: Vec<f64> = m
            .targets
            .iter()
            .flat_map(|t| t.queue.iter().map(|q| q.run_ms))
            .collect();
        let want_run: Vec<f64> = e["queueRun"]
            .as_array()
            .unwrap()
            .iter()
            .map(|x| x.as_f64().unwrap())
            .collect();
        assert_eq!(queue_run, want_run);
        let want_repos = e["repos"].as_array().unwrap();
        assert_eq!(m.active_repos.len(), want_repos.len());
        for (r, w) in m.active_repos.iter().zip(want_repos) {
            assert_eq!(r.name, w["name"].as_str().unwrap());
            assert_eq!(r.jobs, w["jobs"].as_u64().unwrap() as usize);
            assert_eq!(r.running, w["running"].as_u64().unwrap() as usize);
            assert_eq!(r.queued, w["queued"].as_u64().unwrap() as usize);
            assert_eq!(r.pass_rate, w["passRate"].as_f64());
            assert_eq!(r.run_p50, w["runP50"].as_f64());
            assert_eq!(r.wait_p50, w["waitP50"].as_f64());
        }
        for (r, w) in m.active_repos.iter().zip(e["repoInfo"].as_array().unwrap()) {
            assert_eq!(r.owner, w[0].as_str().unwrap());
            assert_eq!(r.url, w[1].as_str().unwrap());
        }
        for (r, w) in m.active_repos.iter().zip(e["lastInfo"].as_array().unwrap()) {
            let kind = r.last.as_ref().map(|j| match j.kind {
                Kind::Running => "running",
                Kind::Queued => "queued",
                Kind::Success => "success",
                Kind::Failure => "failure",
                Kind::Cancelled => "cancelled",
                Kind::Skipped => "skipped",
            });
            assert_eq!(r.last.as_ref().map(|j| j.job.name.as_str()), w[0].as_str());
            assert_eq!(kind, w[1].as_str());
        }
        for (r, (want_last, want_at)) in m.active_repos.iter().zip(
            e["lastJob"]
                .as_array()
                .unwrap()
                .iter()
                .zip(e["lastAt"].as_array().unwrap()),
        ) {
            assert_eq!(
                r.last.as_ref().map(|j| j.job.id),
                want_last.as_u64(),
                "last job"
            );
            assert_eq!(r.last_at, want_at.as_i64(), "lastAt");
        }
    }

    #[test]
    fn quantiles() {
        assert_eq!(quantile(&[3.0, 1.0, 2.0], 0.5), Some(2.0));
        assert_eq!(quantile(&[], 0.5), None);
    }
}
