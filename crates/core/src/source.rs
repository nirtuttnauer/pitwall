//! Sources: anything with machines, slots and a queue of jobs, so one wall can show them all.
//!
//! GitHub Actions on Kubernetes is the first source (`impl Source for poller::State`, with the
//! `poll` feature). Others (GitLab runners, Kubernetes Jobs, cron on a home server, a private
//! fleet) implement the same trait and `gather` puts them on one wall. The types here are plain
//! data with no I/O, so a source can live in another crate, including one outside this repo.

use serde::Serialize;

/// A machine that runs jobs.
#[derive(Serialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Machine {
    /// Unique within its source.
    pub id: String,
    pub name: String,
    pub arch: Option<String>,
    pub ready: bool,
    /// Jobs it can run at once (its bays). 0 when it takes none right now.
    pub slots: usize,
}

#[derive(Serialize, Clone, Copy, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum Status {
    Queued,
    Running,
    Done,
}

/// A step of a job, for the step bar.
#[derive(Serialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct WorkStep {
    pub name: String,
    pub status: Status,
    pub ok: Option<bool>,
}

/// One job from any source.
#[derive(Serialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct WorkItem {
    /// Unique within its source.
    pub id: String,
    pub name: String,
    /// What it belongs to: a repo, a project, a cron table.
    pub group: String,
    pub status: Status,
    /// Finished jobs: whether it passed.
    pub ok: Option<bool>,
    /// The machine running it (a `Machine::id`), once it runs.
    pub machine: Option<String>,
    /// Who or what started it: a login, a bot, an agent.
    pub author: Option<String>,
    pub created_at: Option<i64>,
    pub started_at: Option<i64>,
    pub completed_at: Option<i64>,
    pub url: Option<String>,
    pub steps: Vec<WorkStep>,
}

/// What a source can tell the wall. Cheap to call: a source answers from what it last polled.
pub trait Source {
    /// A short name for the kind of source: "github-actions", "gitlab", "k8s-jobs".
    fn kind(&self) -> &str;
    fn machines(&self) -> Vec<Machine>;
    /// Every job it knows about, newest first: queued, running and recently finished.
    fn work(&self) -> Vec<WorkItem>;
}

/// Every source's machines and jobs, with the source's kind beside each.
#[derive(Serialize, Clone, Debug, Default, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Wall {
    pub machines: Vec<(String, Machine)>,
    pub work: Vec<(String, WorkItem)>,
}

impl Wall {
    pub fn slots(&self) -> usize {
        self.machines.iter().map(|(_, m)| m.slots).sum()
    }
    pub fn count(&self, status: Status) -> usize {
        self.work.iter().filter(|(_, w)| w.status == status).count()
    }
}

/// Put every source on one wall.
pub fn gather(sources: &[&dyn Source]) -> Wall {
    let mut wall = Wall::default();
    for s in sources {
        let kind = s.kind().to_string();
        wall.machines
            .extend(s.machines().into_iter().map(|m| (kind.clone(), m)));
        wall.work
            .extend(s.work().into_iter().map(|w| (kind.clone(), w)));
    }
    wall
}

#[cfg(feature = "poll")]
mod github_actions {
    use super::*;
    use crate::poller::{Job, State};

    fn status(s: &str) -> Status {
        match s {
            "completed" => Status::Done,
            "in_progress" => Status::Running,
            _ => Status::Queued,
        }
    }
    fn ok(conclusion: &Option<String>) -> Option<bool> {
        conclusion
            .as_deref()
            .map(|c| c == "success" || c == "skipped")
    }

    fn item(repo: &str, j: &Job) -> WorkItem {
        WorkItem {
            id: j.id.to_string(),
            name: j.name.clone(),
            group: repo.to_string(),
            status: status(&j.status),
            ok: ok(&j.conclusion),
            machine: j.runner.clone(),
            author: j.actor.clone(),
            created_at: j.created_at,
            started_at: j.started_at,
            completed_at: j.completed_at,
            url: Some(j.url.clone()).filter(|u| !u.is_empty()),
            steps: j
                .steps
                .iter()
                .map(|s| WorkStep {
                    name: s.name.clone(),
                    status: status(&s.status),
                    ok: ok(&s.conclusion),
                })
                .collect(),
        }
    }

    /// GitHub Actions runners on Kubernetes (Actions Runner Controller): today's Pitwall.
    impl Source for State {
        fn kind(&self) -> &str {
            "github-actions"
        }
        fn machines(&self) -> Vec<Machine> {
            self.targets
                .iter()
                .flat_map(|t| {
                    t.nodes.iter().map(move |n| Machine {
                        id: format!("{}/{}", t.id, n.name),
                        name: n.name.clone(),
                        arch: n.arch.clone(),
                        ready: n.ready,
                        slots: crate::model::node_slots(t, n),
                    })
                })
                .collect()
        }
        fn work(&self) -> Vec<WorkItem> {
            let mut all: Vec<WorkItem> = self
                .jobs
                .iter()
                .flat_map(|(repo, jobs)| jobs.iter().map(move |j| item(repo, j)))
                .collect();
            all.sort_by_key(|w| std::cmp::Reverse(w.created_at.unwrap_or(0)));
            all
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A source that is not GitHub: a cron table on one box.
    struct Cron;
    impl Source for Cron {
        fn kind(&self) -> &str {
            "cron"
        }
        fn machines(&self) -> Vec<Machine> {
            vec![Machine {
                id: "box".into(),
                name: "box".into(),
                arch: None,
                ready: true,
                slots: 1,
            }]
        }
        fn work(&self) -> Vec<WorkItem> {
            vec![WorkItem {
                id: "backup".into(),
                name: "nightly backup".into(),
                group: "crontab".into(),
                status: Status::Running,
                ok: None,
                machine: Some("box".into()),
                author: None,
                created_at: Some(1),
                started_at: Some(1),
                completed_at: None,
                url: None,
                steps: vec![],
            }]
        }
    }

    #[test]
    fn gathers_any_source() {
        let wall = gather(&[&Cron, &Cron]);
        assert_eq!(wall.slots(), 2);
        assert_eq!(wall.count(Status::Running), 2);
        assert_eq!(wall.machines[0].0, "cron");
    }

    #[cfg(feature = "poll")]
    #[test]
    fn github_actions_is_a_source() {
        let now = 1_796_603_354_000;
        let state = crate::demo::state(now);
        let model = crate::model::build(&state, now, 6 * 3_600_000, &[]);
        let wall = gather(&[&state, &Cron]);
        // The same bays the dashboard draws, plus the cron box.
        assert_eq!(wall.slots(), model.total_slots + 1);
        let gh = wall.work.iter().filter(|(k, _)| k == "github-actions");
        assert_eq!(
            gh.clone()
                .filter(|(_, w)| w.status == Status::Running)
                .count(),
            model.running_count
        );
        assert!(gh.clone().all(|(_, w)| !w.group.is_empty()));
        assert!(wall
            .work
            .windows(2)
            .take(5)
            .all(|p| p[0].0 != "github-actions"
                || p[1].0 != "github-actions"
                || p[0].1.created_at >= p[1].1.created_at));
    }
}
