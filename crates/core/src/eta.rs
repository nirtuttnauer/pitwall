//! Strategy calls: how long a push would wait for a runner and how long it would run, if you
//! pushed now. Builds on the model's queue estimate: the bays free up as their jobs finish,
//! the jobs already waiting go first, and then the push's jobs take the next free bays.
//!
//! Which jobs a push starts comes from the repo's latest runs: for each workflow, the jobs
//! of its newest finished run for that event (a push, unless you ask for another). Each job's run
//! time comes from its own earlier runs, played at quick, typical and slow run times to
//! give every answer a range, the same way the queue does.

use crate::model::{self, Basis, JobView, Kind, Model, TargetView};
use crate::poller::State;
use std::collections::{BTreeMap, BTreeSet};

/// The quantiles of past run times played for the quick, typical and slow cases.
const QUICK: f64 = 0.25;
const TYPICAL: f64 = 0.5;
const SLOW: f64 = 0.75;

/// A typical, quick and slow value: `low <= mid <= high`.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Range {
    pub mid: f64,
    pub low: f64,
    pub high: f64,
}

impl Range {
    fn of(typical: f64, quick: f64, slow: f64) -> Range {
        Range {
            mid: typical,
            low: quick.min(typical),
            high: slow.max(typical),
        }
    }
    /// The same range as durations from `now`, never below zero.
    pub fn from_now(self, now: i64) -> Range {
        let d = |x: f64| (x - now as f64).max(0.0);
        Range {
            mid: d(self.mid),
            low: d(self.low),
            high: d(self.high),
        }
    }
}

/// One job a push would start.
#[derive(Clone, Debug)]
pub struct PushJob {
    pub name: String,
    pub workflow: String,
    pub target_id: String,
    /// What the run-time estimate rests on, and how many past runs.
    pub basis: Basis,
    pub runs_on_record: usize,
    pub run: Range,
    /// Absolute times (ms since the epoch).
    pub starts: Range,
    pub ends: Range,
}

/// A busy bay and when it should free up.
#[derive(Clone, Debug)]
pub struct FreeBay {
    pub target_id: String,
    pub node: String,
    /// 1-based, as the screens number bays on a node.
    pub bay: usize,
    pub repo: Option<String>,
    pub job: Option<String>,
    pub free_at: f64,
}

/// How busy the runners are for this push.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Verdict {
    /// Every job should start within a minute.
    Clear,
    /// Some wait, under ten minutes.
    Busy,
    /// Ten minutes or more before every job has a runner.
    BackedUp,
}

impl Verdict {
    pub fn name(self) -> &'static str {
        match self {
            Verdict::Clear => "clear",
            Verdict::Busy => "busy",
            Verdict::BackedUp => "backed_up",
        }
    }
}

#[derive(Clone, Debug)]
pub struct Eta {
    /// owner/name
    pub repo: String,
    pub now: i64,
    /// The event whose runs the job list came from (push, pull_request, ...).
    pub event: String,
    /// The runs the job list came from: (workflow, run id, branch).
    pub from_runs: Vec<(String, u64, String)>,
    pub jobs: Vec<PushJob>,
    /// Jobs already waiting on the same targets, which go first.
    pub ahead: usize,
    /// The first job's start, the last job's start, and the last job's end (absolute).
    pub first_start: Range,
    pub all_started: Range,
    pub done: Range,
    /// The busy bay on these targets that frees first, if every bay is busy.
    pub next_free: Option<FreeBay>,
    pub bays: usize,
    pub busy: usize,
    pub verdict: Verdict,
}

impl Eta {
    /// The longest of the push's jobs, at quick, typical and slow run times.
    pub fn longest_run(&self) -> Range {
        let max = |f: fn(&Range) -> f64| self.jobs.iter().map(|j| f(&j.run)).fold(0.0, f64::max);
        Range {
            mid: max(|r| r.mid),
            low: max(|r| r.low),
            high: max(|r| r.high),
        }
    }

    /// One sentence: "A push to acme/api waits about 6m and runs about 11m, so it's done in
    /// about 17m (14m–21m). Bay 2 on pi-5 frees up in 4m."
    pub fn summary(&self) -> String {
        let a = |ms: f64| crate::format::approx(Some(ms));
        let wait = self.first_start.from_now(self.now);
        let done = self.done.from_now(self.now);
        let run = self.longest_run();
        let starts = if wait.mid < 60e3 {
            "starts now".to_string()
        } else {
            format!("waits about {}", a(wait.mid))
        };
        let range = if a(done.low) == a(done.high) {
            String::new()
        } else {
            format!(" ({}–{})", a(done.low), a(done.high))
        };
        let mut out = format!(
            "A push to {} {starts} and runs about {}, so it's done in about {}{range}.",
            self.repo,
            a(run.mid),
            a(done.mid)
        );
        if let Some(b) = &self.next_free {
            out.push_str(&format!(
                " Bay {} on {} frees up in {}.",
                b.bay,
                b.node,
                a((b.free_at - self.now as f64).max(0.0))
            ));
        }
        if self.ahead > 0 && wait.mid >= 60e3 {
            let jobs = if self.ahead == 1 {
                "job is"
            } else {
                "jobs are"
            };
            out.push_str(&format!(" {} {jobs} ahead of it.", self.ahead));
        }
        out
    }
}

/// Find a repo by owner/name or just name, case aside, among the repos with runners and
/// those with jobs.
pub fn find_repo(data: &State, repo: &str) -> Result<String, String> {
    let want = repo.trim().trim_end_matches(".git").to_lowercase();
    let known: BTreeSet<String> = data
        .repos
        .iter()
        .map(|r| r.full())
        .chain(data.jobs.keys().cloned())
        .collect();
    let hits: Vec<&String> = known
        .iter()
        .filter(|f| {
            let f = f.to_lowercase();
            f == want || f.split('/').nth(1) == Some(want.as_str())
        })
        .collect();
    match hits.as_slice() {
        [one] => Ok((*one).clone()),
        [] if known.is_empty() => Err(format!("No repo {repo:?}: Pitwall sees no repos yet.")),
        [] => Err(format!(
            "No repo {repo:?}. Pitwall knows {}.",
            known.into_iter().collect::<Vec<_>>().join(", ")
        )),
        many => Err(format!(
            "{repo:?} could be {}: give it as owner/name.",
            many.iter()
                .map(|s| s.as_str())
                .collect::<Vec<_>>()
                .join(" or ")
        )),
    }
}

/// The jobs a push would start: per workflow, the jobs of its newest finished run for the
/// event (or its newest run, when none has finished).
/// Skipped jobs don't take a runner, so they're left out.
fn template<'a>(jobs: &'a [JobView], event: Option<&str>) -> (String, Vec<&'a JobView>) {
    let events: BTreeSet<&str> = jobs.iter().map(|j| j.job.event.as_str()).collect();
    let event = match event {
        Some(e) => e.to_string(),
        None if events.contains("push") => "push".into(),
        None => jobs
            .iter()
            .max_by_key(|j| j.job.run_id)
            .map_or("push".into(), |j| j.job.event.clone()),
    };
    // A finished run shows every job the workflow starts; a run still going may not list
    // them all yet, so it's only used when no run has finished.
    let unfinished: BTreeSet<u64> = jobs
        .iter()
        .filter(|j| j.job.status != "completed")
        .map(|j| j.job.run_id)
        .collect();
    let mut newest: BTreeMap<&str, (bool, u64)> = BTreeMap::new();
    for j in jobs.iter().filter(|j| j.job.event == event) {
        let key = (!unfinished.contains(&j.job.run_id), j.job.run_id);
        let e = newest.entry(j.job.workflow.as_str()).or_insert(key);
        *e = (*e).max(key);
    }
    let newest: BTreeMap<&str, u64> = newest.into_iter().map(|(w, (_, id))| (w, id)).collect();
    // One per job name in each run: the latest attempt.
    let mut picked: BTreeMap<(&str, &str), &JobView> = BTreeMap::new();
    for j in jobs {
        if newest.get(j.job.workflow.as_str()) != Some(&j.job.run_id) || j.kind == Kind::Skipped {
            continue;
        }
        let k = (j.job.workflow.as_str(), j.job.name.as_str());
        if picked.get(&k).is_none_or(|p| p.job.attempt < j.job.attempt) {
            picked.insert(k, j);
        }
    }
    (event, picked.into_values().collect())
}

/// Predict a push to `repo` (owner/name) made now. `event` picks which runs show the jobs a
/// push starts (default: push, else whatever the repo's latest run was).
pub fn estimate(
    data: &State,
    m: &Model,
    now: i64,
    repo: &str,
    event: Option<&str>,
) -> Result<Eta, String> {
    let full = find_repo(data, repo)?;
    let views: Vec<JobView> = data
        .jobs
        .get(&full)
        .map(|js| {
            js.iter()
                .map(|j| JobView {
                    repo: full.split('/').nth(1).unwrap_or(&full).to_string(),
                    repo_full: full.clone(),
                    kind: Kind::of(j),
                    job: j.clone(),
                })
                .collect()
        })
        .unwrap_or_default();
    let (event, push) = template(&views, event);
    if push.is_empty() {
        return Err(if views.is_empty() {
            format!("{full} has no recent jobs on your runners, so there's nothing to go on yet.")
        } else {
            format!("{full} has no recent {event} runs on your runners. Try another event.")
        });
    }
    let target = |id: &str| m.targets.iter().find(|t| t.target.id == id);
    let used: BTreeSet<&str> = push.iter().map(|j| j.job.target_id.as_str()).collect();
    let targets: Vec<&TargetView> = used.iter().filter_map(|id| target(id)).collect();

    // Play the bays, then the queue ahead, then the push, at one quantile: (start, run) per job.
    let play = |q: f64| -> Vec<(f64, f64)> {
        let mut lanes: BTreeMap<&str, Vec<f64>> = targets
            .iter()
            .map(|t| {
                let mut free = model::lanes(t, now, &m.times, q);
                for w in &t.queue {
                    model::take_lane(&mut free, m.times.run(&w.job, q), now);
                }
                (t.target.id.as_str(), free)
            })
            .collect();
        push.iter()
            .map(|j| {
                let run = m.times.run(j, q);
                let free = lanes
                    .entry(j.job.target_id.as_str())
                    .or_insert_with(|| vec![now as f64]);
                (model::take_lane(free, run, now), run)
            })
            .collect()
    };
    let (typical, quick, slow) = (play(TYPICAL), play(QUICK), play(SLOW));
    let jobs: Vec<PushJob> = push
        .iter()
        .enumerate()
        .map(|(k, j)| {
            let (samples, basis) = m.times.samples(j);
            let at = |p: &[(f64, f64)]| p[k].0;
            let end = |p: &[(f64, f64)]| p[k].0 + p[k].1;
            PushJob {
                name: j.job.name.clone(),
                workflow: j.job.workflow.clone(),
                target_id: j.job.target_id.clone(),
                basis,
                runs_on_record: samples.len(),
                run: Range::of(typical[k].1, quick[k].1, slow[k].1),
                starts: Range::of(at(&typical), at(&quick), at(&slow)),
                ends: Range::of(end(&typical), end(&quick), end(&slow)),
            }
        })
        .collect();
    let over = |f: fn(&PushJob) -> Range, pick: fn(f64, f64) -> f64| {
        let rs: Vec<Range> = jobs.iter().map(f).collect();
        let fold = |g: fn(&Range) -> f64| rs.iter().map(g).reduce(pick).unwrap_or(now as f64);
        Range {
            mid: fold(|r| r.mid),
            low: fold(|r| r.low),
            high: fold(|r| r.high),
        }
    };
    let first_start = over(|j| j.starts, f64::min);
    let all_started = over(|j| j.starts, f64::max);
    let done = over(|j| j.ends, f64::max);

    let mut free_bays: Vec<FreeBay> = vec![];
    let (mut bays, mut busy) = (0, 0);
    for t in &targets {
        for n in &t.nodes {
            for (i, b) in n.bays.iter().enumerate() {
                bays += 1;
                if b.idle() {
                    continue;
                }
                busy += 1;
                free_bays.push(FreeBay {
                    target_id: t.target.id.clone(),
                    node: n.node.name.clone(),
                    bay: i + 1,
                    repo: b
                        .job
                        .as_ref()
                        .map(|j| j.repo_full.clone())
                        .or(b.repo.clone()),
                    job: b.job.as_ref().map(|j| j.job.name.clone()),
                    free_at: model::bay_free_at(b, now, &m.times, TYPICAL),
                });
            }
        }
    }
    let next_free = (busy == bays && bays > 0)
        .then(|| {
            free_bays
                .into_iter()
                .min_by(|a, b| a.free_at.total_cmp(&b.free_at))
        })
        .flatten();
    let wait = all_started.mid - now as f64;
    let verdict = if wait < 60e3 {
        Verdict::Clear
    } else if wait < 600e3 {
        Verdict::Busy
    } else {
        Verdict::BackedUp
    };
    let mut from_runs: Vec<(String, u64, String)> = push
        .iter()
        .map(|j| (j.job.workflow.clone(), j.job.run_id, j.job.branch.clone()))
        .collect();
    from_runs.dedup();
    Ok(Eta {
        repo: full,
        now,
        event,
        from_runs,
        jobs,
        ahead: targets.iter().map(|t| t.queue.len()).sum(),
        first_start,
        all_started,
        done,
        next_free,
        bays,
        busy,
        verdict,
    })
}

/// "owner/name" from a git remote URL (https or ssh, GitHub or not), if it looks like one.
pub fn repo_from_remote(url: &str) -> Option<String> {
    let url = url.trim().trim_end_matches('/').trim_end_matches(".git");
    let path = match url.split_once("://") {
        Some((_, rest)) => rest.split_once('/')?.1,
        None => url.split_once(':')?.1,
    };
    let parts: Vec<&str> = path.split('/').filter(|p| !p.is_empty()).collect();
    match parts.as_slice() {
        [.., owner, name] => Some(format!("{owner}/{name}")),
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::poller::{HistoryRecord, Job};

    const NOW: i64 = 1_796_603_354_000;
    const MIN: f64 = 60e3;

    fn demo() -> (State, Vec<HistoryRecord>) {
        (crate::demo::state(NOW), crate::demo::history(NOW))
    }

    fn est(data: &State, history: &[HistoryRecord], repo: &str) -> Eta {
        let m = model::build(data, NOW, 6 * 3_600_000, history);
        estimate(data, &m, NOW, repo, None).unwrap()
    }

    #[test]
    fn free_bays_mean_no_wait() {
        let (data, history) = demo();
        let e = est(&data, &history, "webshop");
        assert_eq!(e.repo, "acme/webshop");
        assert_eq!(e.jobs.len(), 2, "unit tests and browser tests");
        assert_eq!(e.verdict, Verdict::Clear);
        assert!(e.next_free.is_none(), "there are idle bays");
        // Runs come from a month of history, close to the demo's 6 and 14 minutes.
        let unit = e.jobs.iter().find(|j| j.name == "Unit tests").unwrap();
        assert_eq!(unit.basis, Basis::Job);
        assert!(unit.runs_on_record > 10);
        assert!(
            (4.0 * MIN..9.0 * MIN).contains(&unit.run.mid),
            "{:?}",
            unit.run
        );
        assert!(unit.run.low <= unit.run.mid && unit.run.mid <= unit.run.high);
        assert!(e.done.mid >= NOW as f64 + 10.0 * MIN);
        let line = e.summary();
        assert!(
            line.starts_with("A push to acme/webshop starts now and runs about 1"),
            "{line}"
        );
        assert!(!line.contains("Bay "), "{line}");
    }

    /// Fill every bay with a long job and queue more: the push has to wait its turn.
    fn jammed() -> (State, Vec<HistoryRecord>) {
        let (mut data, history) = demo();
        let t = &mut data.targets[0];
        t.slots_per_node = Some(1);
        let busy: Vec<String> = t.nodes.iter().map(|n| n.name.clone()).collect();
        t.pods
            .retain(|p| p.phase == "Running" && busy.contains(p.node.as_ref().unwrap()));
        let api = data.jobs.get_mut("acme/api").unwrap();
        let template = api[0].clone();
        // Ten more api jobs waiting, each ~9-11 minutes.
        for k in 0..10 {
            let mut j = template.clone();
            j.id = 9_000_000 + k;
            j.run_id = 9_000_000 + k;
            j.status = "queued".into();
            j.conclusion = None;
            j.started_at = None;
            j.completed_at = None;
            j.runner = None;
            j.created_at = Some(NOW - 60_000 * (20 - k as i64));
            api.insert(0, j);
        }
        (data, history)
    }

    #[test]
    fn a_jammed_target_makes_the_push_wait() {
        let (data, history) = jammed();
        let m = model::build(&data, NOW, 6 * 3_600_000, &history);
        let e = estimate(&data, &m, NOW, "acme/docs", None).unwrap();
        assert_eq!(e.ahead, m.targets[0].queue.len());
        assert!(e.ahead >= 10);
        assert_eq!(e.verdict, Verdict::BackedUp);
        assert!(
            e.first_start.mid > NOW as f64 + 10.0 * MIN,
            "{:?}",
            e.first_start
        );
        assert!(e.first_start.low <= e.first_start.mid && e.first_start.mid <= e.first_start.high);
        assert!(e.done.mid > e.all_started.mid);
        let free = e.next_free.clone().expect("every bay is busy");
        assert!(free.free_at >= NOW as f64 + 30e3);
        assert!(free.free_at <= e.first_start.mid);
        assert_eq!(e.busy, e.bays);
        let line = e.summary();
        assert!(line.contains("waits about "), "{line}");
        assert!(
            line.contains(&format!("Bay {} on {} frees up in", free.bay, free.node)),
            "{line}"
        );
        assert!(
            line.contains(&format!("{} jobs are ahead of it.", e.ahead)),
            "{line}"
        );
    }

    #[test]
    fn the_push_waits_for_the_queue_the_model_shows() {
        // The push's first job starts no sooner than the last queued job ahead of it.
        let (data, history) = jammed();
        let m = model::build(&data, NOW, 6 * 3_600_000, &history);
        let e = estimate(&data, &m, NOW, "acme/docs", None).unwrap();
        let last_queued = m.targets[0]
            .queue
            .iter()
            .map(|q| q.starts_at)
            .fold(0.0, f64::max);
        assert!(e.first_start.mid >= last_queued);
    }

    #[test]
    fn template_takes_each_workflows_newest_push_run() {
        let mk = |run_id: u64, workflow: &str, name: &str, event: &str, conclusion: &str| JobView {
            repo: "r".into(),
            repo_full: "o/r".into(),
            kind: Kind::Success,
            job: Job {
                id: run_id * 10 + name.len() as u64,
                run_id,
                name: name.into(),
                workflow: workflow.into(),
                event: event.into(),
                status: "completed".into(),
                conclusion: Some(conclusion.into()),
                attempt: 1,
                ..Job::default()
            },
        };
        let mut jobs = vec![
            mk(1, "CI", "old", "push", "success"),
            mk(2, "CI", "test", "push", "success"),
            mk(2, "CI", "lint", "push", "success"),
            mk(3, "CI", "test", "pull_request", "success"),
            mk(4, "Docs", "build", "push", "success"),
        ];
        let mut skipped = mk(4, "Docs", "deploy", "push", "skipped");
        skipped.kind = Kind::Skipped;
        jobs.push(skipped);
        // A newer CI push still queued lists only one job so far: the finished run wins.
        let mut queued = mk(5, "CI", "test", "push", "success");
        queued.job.status = "queued".into();
        queued.job.conclusion = None;
        queued.kind = Kind::Queued;
        jobs.push(queued);
        let (event, t) = template(&jobs, None);
        assert_eq!(event, "push");
        let names: Vec<&str> = t.iter().map(|j| j.job.name.as_str()).collect();
        assert_eq!(names, ["lint", "test", "build"]);
        let (event, t) = template(&jobs, Some("pull_request"));
        assert_eq!(event, "pull_request");
        assert_eq!(t.len(), 1);
    }

    #[test]
    fn repos_by_name_or_remote() {
        let (data, _) = demo();
        assert_eq!(find_repo(&data, "API").unwrap(), "acme/api");
        assert_eq!(find_repo(&data, "acme/docs.git").unwrap(), "acme/docs");
        assert!(find_repo(&data, "nope").unwrap_err().contains("acme/api"));
        assert_eq!(
            repo_from_remote("git@github.com:acme/api.git").as_deref(),
            Some("acme/api")
        );
        assert_eq!(
            repo_from_remote("https://github.com/acme/web-shop/").as_deref(),
            Some("acme/web-shop")
        );
        assert_eq!(
            repo_from_remote("ssh://git@gitlab.example.com:2222/team/sub/app.git").as_deref(),
            Some("sub/app")
        );
        assert_eq!(repo_from_remote("nonsense"), None);
    }

    #[test]
    fn unknown_history_still_answers() {
        let (data, _) = demo();
        let e = est(&data, &[], "docs");
        assert!(!e.jobs.is_empty());
        assert!(e.jobs.iter().all(|j| j.run.mid > 0.0));
    }
}
