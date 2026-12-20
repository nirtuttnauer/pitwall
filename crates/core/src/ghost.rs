//! Ghost cars: a running job races the fastest passing run of the same job that came before
//! it. A port of bestRun in src/ghost.js; the ghost's step times line up with the live job's
//! steps by name, so the screen can show where it crossed each step boundary.

use crate::poller::{HistoryRecord, Job};

/// The best earlier run of a job: its time and step times.
#[derive(Clone, Debug, PartialEq)]
pub struct Ghost {
    pub id: u64,
    /// The run's whole time, completed - started.
    pub ms: i64,
    pub branch: Option<String>,
    pub completed: i64,
    pub same_branch: bool,
    /// Each step's name and how long it took.
    pub steps: Vec<(String, f64)>,
}

fn run_time(r: &HistoryRecord) -> i64 {
    r.completed.unwrap_or_default() - r.started.unwrap_or_default()
}

/// A record that passed, so its times are there: success, both times, and step times.
fn passed(r: &HistoryRecord) -> bool {
    r.result.as_deref() == Some("success")
        && matches!((r.started, r.completed), (Some(s), Some(c)) if s != 0 && c > s)
        && !r.steps.is_empty()
}

/// The quickest of some records; on a tie the first one wins, as the page's reduce does.
fn fastest<'a>(rs: &[&'a HistoryRecord]) -> &'a HistoryRecord {
    rs.iter()
        .copied()
        .reduce(|a, b| if run_time(b) < run_time(a) { b } else { a })
        .expect("fastest of nothing")
}

/// The quickest record on `branch`, if any.
fn pick<'a>(mine: &[&'a HistoryRecord], branch: &str) -> Option<&'a HistoryRecord> {
    let rs: Vec<&HistoryRecord> = mine
        .iter()
        .copied()
        .filter(|r| r.branch.as_deref() == Some(branch))
        .collect();
    (!rs.is_empty()).then(|| fastest(&rs))
}

/// The fastest passing run of `job` in history (repo and job name match), preferring runs on
/// the job's own branch, then main (or master), then any branch. None when there is none.
/// `repo_full` is the job's "owner/name".
pub fn best_run(history: &[HistoryRecord], repo_full: &str, job: &Job) -> Option<Ghost> {
    let short = repo_full.rsplit('/').next().unwrap_or(repo_full);
    let mine: Vec<&HistoryRecord> = history
        .iter()
        .filter(|r| r.id != job.id && r.name == job.name)
        .filter(|r| {
            r.repo == repo_full || (r.repo.contains('/') && r.repo.rsplit('/').next() == Some(short))
        })
        .filter(|r| passed(r))
        .collect();
    if mine.is_empty() {
        return None;
    }
    let r = pick(&mine, &job.branch)
        .or_else(|| pick(&mine, "main"))
        .or_else(|| pick(&mine, "master"))
        .unwrap_or_else(|| fastest(&mine));
    Some(Ghost {
        id: r.id,
        ms: run_time(r),
        branch: r.branch.clone(),
        completed: r.completed.unwrap_or_default(),
        same_branch: r.branch.as_deref() == Some(job.branch.as_str()),
        steps: r.steps.clone(),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A passing run of acme/app's "build" with `ms` taken and `steps` step times.
    fn rec(id: u64, branch: &str, ms: i64, steps: usize) -> HistoryRecord {
        HistoryRecord {
            id,
            repo: "acme/app".into(),
            name: "build".into(),
            branch: Some(branch.into()),
            result: Some("success".into()),
            started: Some(1_000),
            completed: Some(1_000 + ms),
            steps: (0..steps).map(|i| (format!("step {i}"), 10.0)).collect(),
            cpu_peak: None,
            mem_peak: None,
            target: None,
        }
    }

    fn live(branch: &str) -> Job {
        Job {
            id: 1,
            name: "build".into(),
            branch: branch.into(),
            ..Job::default()
        }
    }

    #[test]
    fn the_fastest_passing_run_from_the_jobs_own_branch_first() {
        let slow_main = rec(10, "main", 900, 1);
        let fast_main = rec(11, "main", 500, 1);
        let fast_feature = rec(12, "feature", 700, 1);
        let mut failed = rec(13, "feature", 100, 1);
        failed.result = Some("failure".into());
        let mut other = rec(14, "feature", 50, 1);
        other.name = "lint".into();
        let g = best_run(
            &[slow_main, fast_main, fast_feature, failed, other],
            "acme/app",
            &live("feature"),
        )
        .expect("a ghost");
        assert_eq!(g.id, 12, "own branch wins over a quicker run elsewhere");
        assert!(g.same_branch);
        assert_eq!(g.ms, 700);

        let on_main = best_run(
            &[rec(20, "main", 900, 1), rec(21, "main", 500, 1)],
            "acme/app",
            &live("feature"),
        )
        .expect("a ghost");
        assert_eq!(on_main.id, 21, "then main");
        assert!(!on_main.same_branch);

        // master after main, then any branch.
        let any = best_run(&[rec(30, "x", 800, 1)], "acme/app", &live("feature")).expect("a ghost");
        assert_eq!(any.branch.as_deref(), Some("x"));
    }

    #[test]
    fn only_a_passing_run_with_step_times_can_be_a_ghost() {
        let mut failed = rec(1, "main", 100, 1);
        failed.result = Some("failure".into());
        assert_eq!(best_run(&[failed], "acme/app", &live("main")), None);
        assert_eq!(
            best_run(&[rec(2, "main", 100, 0)], "acme/app", &live("main")),
            None
        );
        assert_eq!(
            best_run(&[rec(3, "main", 100, 1)], "acme/app", &live("main")).map(|g| g.id),
            Some(3)
        );
        // Never races itself.
        assert_eq!(
            best_run(&[rec(1, "main", 100, 1)], "acme/app", &live("main")),
            None
        );
    }

    #[test]
    fn the_repo_matches_by_full_name_or_short_name() {
        let mut same = rec(10, "main", 100, 1);
        same.repo = "acme/app".into();
        assert_eq!(
            best_run(&[same], "acme/app", &live("main")).map(|g| g.id),
            Some(10)
        );
        // The page also matches on the repo's short name, whatever the owner: keep that rule.
        let mut other_owner = rec(11, "main", 100, 1);
        other_owner.repo = "acme/app".into();
        assert_eq!(
            best_run(&[other_owner], "other/app", &live("main")).map(|g| g.id),
            Some(11)
        );
        let mut elsewhere = rec(12, "main", 100, 1);
        elsewhere.repo = "acme/web".into();
        assert_eq!(best_run(&[elsewhere], "acme/app", &live("main")), None);
        let mut bare = rec(13, "main", 100, 1);
        bare.repo = "app".into();
        assert_eq!(
            best_run(&[bare], "acme/app", &live("main")),
            None,
            "no slash, no short name"
        );
    }

    #[test]
    fn a_ghost_carries_its_steps_and_finish() {
        let g = best_run(&[rec(7, "main", 300, 3)], "acme/app", &live("main")).expect("a ghost");
        assert_eq!(g.completed, 1_300);
        assert_eq!(g.steps.len(), 3);
        assert_eq!(g.steps[0], ("step 0".to_string(), 10.0));
    }
}
