//! Demo data, ported from src/demo.js: a fictional two-node cluster with jobs running and
//! waiting, and a month of history, so Pitwall can be tried without a cluster or a GitHub
//! login. Deterministic for a given time.

use crate::poller::{
    GithubState, HistoryRecord, Job, Node, Pod, Repo, State, Step, TargetState, Usage, Vitals,
};
use std::collections::BTreeMap;

const MIN: i64 = 60_000;
const HOUR: i64 = 3_600_000;
const DAY: i64 = 86_400_000;
const GIB: f64 = 1_073_741_824.0;

/// The same generator as the page's demo, so the two show similar data.
struct Rng(u32);
impl Rng {
    fn next(&mut self) -> f64 {
        self.0 = self.0.wrapping_mul(1_664_525).wrapping_add(1_013_904_223);
        self.0 as f64 / 4_294_967_296.0
    }
}

const REPOS: [&str; 3] = ["acme/webshop", "acme/api", "acme/docs"];
const BRANCHES: [&str; 6] = [
    "main",
    "main",
    "checkout-redesign",
    "claude/fix-cart-rounding",
    "renovate/weekly",
    "copilot/search-filters",
];
/// Who pushes each branch, as in src/demo.js: a person unless listed.
fn actor(branch: &str) -> (&'static str, &'static str) {
    match branch {
        "renovate/weekly" => ("renovate[bot]", "Bot"),
        "copilot/search-filters" => ("copilot-swe-agent[bot]", "Bot"),
        _ => ("dev", "User"),
    }
}
const TITLES: [&str; 6] = [
    "Speed up the product grid",
    "Fix rounding in cart totals",
    "Weekly dependency updates",
    "Add filters to search",
    "Retry flaky payment webhook",
    "Tidy the pricing page",
];

struct Def {
    name: &'static str,
    mins: f64,
    steps: &'static [&'static str],
}

fn defs(repo: &str) -> &'static [Def] {
    const WEBSHOP: &[Def] = &[
        Def {
            name: "Unit tests",
            mins: 6.0,
            steps: &[
                "Set up job",
                "actions/checkout",
                "Install dependencies",
                "Run unit tests",
            ],
        },
        Def {
            name: "Browser tests (Chromium)",
            mins: 14.0,
            steps: &[
                "Set up job",
                "actions/checkout",
                "Install dependencies",
                "Install Chromium",
                "Build the site",
                "Run browser tests",
                "Upload report",
            ],
        },
    ];
    const API: &[Def] = &[
        Def {
            name: "Build and test",
            mins: 9.0,
            steps: &[
                "Set up job",
                "actions/checkout",
                "actions/setup-go",
                "Build",
                "Run tests",
                "Integration tests",
            ],
        },
        Def {
            name: "Container image",
            mins: 11.0,
            steps: &[
                "Set up job",
                "actions/checkout",
                "Set up Buildx",
                "Build image",
                "Scan image",
            ],
        },
    ];
    const DOCS: &[Def] = &[Def {
        name: "Build site",
        mins: 3.0,
        steps: &[
            "Set up job",
            "actions/checkout",
            "Install dependencies",
            "Build site",
            "Check links",
        ],
    }];
    match repo {
        "acme/webshop" => WEBSHOP,
        "acme/api" => API,
        _ => DOCS,
    }
}

/// Split a job's time across its steps, heaviest in the middle-late steps.
fn step_times(def: &Def, total_ms: f64, up_to: usize, fail_at: Option<usize>) -> Vec<Step> {
    let n = def.steps.len();
    let weights: Vec<f64> = (0..n)
        .map(|i| {
            if i < 2 {
                0.03
            } else if i == n - 2 {
                0.5
            } else {
                0.2
            }
        })
        .collect();
    let sum: f64 = weights.iter().sum();
    def.steps
        .iter()
        .enumerate()
        .map(|(i, name)| Step {
            name: name.to_string(),
            status: if i < up_to {
                "completed"
            } else if i == up_to {
                "in_progress"
            } else {
                "pending"
            }
            .into(),
            conclusion: (i < up_to).then(|| {
                if Some(i) == fail_at {
                    "failure"
                } else {
                    "success"
                }
                .into()
            }),
            ms: (i < up_to).then(|| (total_ms * weights[i] / sum).round() as i64),
        })
        .collect()
}

struct Spec {
    created: i64,
    wait_ms: f64,
    run_ms: f64,
    status: &'static str,
    conclusion: Option<&'static str>,
    runner: Option<&'static str>,
    branch: usize,
    fail_at: Option<usize>,
    up_to: usize,
}

fn job(id: u64, repo: &str, def: &Def, s: Spec) -> Job {
    let started = (s.status != "queued").then(|| s.created + s.wait_ms as i64);
    let completed = started
        .filter(|_| s.status == "completed")
        .map(|st| st + s.run_ms as i64);
    let up_to = match (s.status, s.fail_at) {
        ("completed", Some(f)) => f + 1,
        ("completed", None) => def.steps.len(),
        _ => s.up_to,
    };
    let branch = BRANCHES[s.branch];
    Job {
        id,
        // Waiting pushes are their own runs: a run has one author, and the queue tags each push with it.
        run_id: if s.status == "queued" {
            9000 + id
        } else {
            9000 + id / 3
        },
        name: def.name.into(),
        workflow: "CI".into(),
        title: TITLES[s.branch].into(),
        pr: None,
        branch: branch.into(),
        sha: Some(format!("c{id}")),
        attempt: 1,
        event: if branch == "main" {
            "push"
        } else {
            "pull_request"
        }
        .into(),
        actor: Some(actor(branch).0.into()),
        author: crate::authors::author_of(
            Some(actor(branch).0),
            Some(actor(branch).1),
            branch,
            None,
        ),
        labels: vec!["pi-k3s".into()],
        label: "pi-k3s".into(),
        target_id: "demo".into(),
        status: s.status.into(),
        conclusion: s.conclusion.map(String::from),
        created_at: Some(s.created),
        started_at: started,
        completed_at: completed,
        runner: s.runner.map(String::from),
        url: format!("https://github.com/{repo}/actions"),
        steps: if s.status == "queued" {
            vec![]
        } else {
            step_times(def, s.run_ms, up_to, s.fail_at)
        },
    }
}

/// The poller's state, as the demo shows it at `now`.
pub fn state(now: i64) -> State {
    let mut r = Rng(42);
    let mut jobs: BTreeMap<String, Vec<Job>> =
        REPOS.iter().map(|k| (k.to_string(), vec![])).collect();
    let mut id = 5000u64;
    // Finished jobs over the last 6 hours.
    let mut t = (now - 6 * HOUR) as f64;
    while t < (now - 25 * MIN) as f64 {
        let repo = REPOS[(r.next() * 2.4) as usize];
        let ds = defs(repo);
        let def = &ds[(r.next() * ds.len() as f64) as usize];
        let fail = r.next() < 0.2;
        let i = (r.next() * BRANCHES.len() as f64) as usize;
        let spec = Spec {
            created: t as i64,
            wait_ms: (0.5 + r.next() * 4.0) * MIN as f64,
            run_ms: def.mins * MIN as f64 * (0.85 + r.next() * 0.4),
            status: "completed",
            conclusion: Some(if fail { "failure" } else { "success" }),
            runner: None,
            branch: i,
            fail_at: fail.then(|| def.steps.len() - 2),
            up_to: 0,
        };
        jobs.get_mut(repo).unwrap().push(job(id, repo, def, spec));
        id += 1;
        t += (8.0 + r.next() * 14.0) * MIN as f64;
    }
    // Each repo's latest push to main ran its whole CI, so a push has a job list to go by.
    for (k, repo) in REPOS.iter().enumerate() {
        let created = now - (40 + 3 * k as i64) * MIN;
        // Start on a fresh run id (9000 + id / 3), newer than the finished jobs' and older
        // than the running ones'.
        id = (id / 3 + 1) * 3;
        for def in defs(repo) {
            let spec = Spec {
                created,
                wait_ms: (0.5 + r.next() * 2.0) * MIN as f64,
                run_ms: def.mins * MIN as f64 * (0.9 + r.next() * 0.2),
                status: "completed",
                conclusion: Some("success"),
                runner: None,
                branch: 0,
                fail_at: None,
                up_to: 0,
            };
            jobs.get_mut(*repo).unwrap().push(job(id, repo, def, spec));
            id += 1;
        }
    }
    id = (id / 3 + 1) * 3;
    // Three running (two on the Pi, one on the second node) and three queued.
    let mut add = |repo: &str,
                   n: usize,
                   ago: i64,
                   status: &'static str,
                   up_to: usize,
                   runner: Option<&'static str>,
                   b: usize| {
        let def = &defs(repo)[n];
        let running = status == "in_progress";
        let spec = Spec {
            created: if running {
                now - ago - 2 * MIN
            } else {
                now - ago
            },
            wait_ms: if running { 2.0 * MIN as f64 } else { 0.0 },
            run_ms: if running { def.mins * MIN as f64 } else { 0.0 },
            status,
            conclusion: None,
            runner,
            branch: b,
            fail_at: None,
            up_to,
        };
        jobs.get_mut(repo).unwrap().push(job(id, repo, def, spec));
        id += 1;
    };
    add(
        "acme/webshop",
        1,
        9 * MIN,
        "in_progress",
        5,
        Some("pi-k3s-runner-7xk2p"),
        2,
    );
    add(
        "acme/api",
        0,
        4 * MIN,
        "in_progress",
        4,
        Some("pi-k3s-runner-m4qzt"),
        0,
    );
    add(
        "acme/webshop",
        0,
        2 * MIN,
        "in_progress",
        3,
        Some("pi-k3s-runner-c9d8h"),
        3,
    );
    add("acme/api", 1, 5 * MIN, "queued", 0, None, 5);
    add("acme/webshop", 1, 3 * MIN, "queued", 0, None, 3);
    add("acme/docs", 0, MIN, "queued", 0, None, 4);
    for js in jobs.values_mut() {
        js.sort_by_key(|j| std::cmp::Reverse(j.created_at));
    }

    let repos: Vec<Repo> = REPOS
        .iter()
        .map(|full| Repo {
            owner: "acme".into(),
            name: full.rsplit('/').next().unwrap().into(),
            url: format!("https://github.com/{full}"),
            target_ids: vec!["demo".into()],
        })
        .collect();
    let pod = |name: &str, repo: &str, node: &str, ago: i64, cpu_m: f64, mem: f64| Pod {
        name: name.into(),
        namespace: format!("arc-{repo}"),
        repo: repo.into(),
        phase: "Running".into(),
        node: Some(node.into()),
        started_at: Some(now - ago),
        usage: Some(Usage { cpu_m, mem }),
    };
    let node =
        |name: &str, cpu_m: f64, mem: f64, control: bool, arch: &str, used: (f64, f64)| Node {
            name: name.into(),
            cpu_m,
            mem,
            ready: true,
            control,
            arch: Some(arch.into()),
            schedulable: true,
            usage: Some(Usage {
                cpu_m: used.0,
                mem: used.1,
            }),
            slots_fixed: None,
            runner: false,
        };
    State {
        targets: vec![TargetState {
            id: "demo".into(),
            name: "garage".into(),
            label: "pi-k3s".into(),
            hosts: vec!["garage-pi.local".into(), "garage-pi".into()],
            slots_per_node: None,
            ok: true,
            error: None,
            checked_at: Some(now - 4000),
            asked_at: None,
            host: Some("garage-pi.local".into()),
            runner_cpu_m: 1200.0,
            runner_requests: repos
                .iter()
                .map(|r| crate::poller::RunnerRequest {
                    repo: r.full(),
                    cpu_m: Some(1200.0),
                    mem: Some(2.0 * GIB),
                })
                .collect(),
            repos: repos.clone(),
            nodes: vec![
                node(
                    "garage-pi",
                    4000.0,
                    8.0 * GIB,
                    true,
                    "arm64",
                    (2900.0, 4.1 * GIB),
                ),
                node(
                    "attic-nuc",
                    8000.0,
                    16.0 * GIB,
                    false,
                    "amd64",
                    (1300.0, 3.2 * GIB),
                ),
            ],
            pods: vec![
                pod(
                    "pi-k3s-runner-7xk2p",
                    "webshop",
                    "garage-pi",
                    9 * MIN,
                    1180.0,
                    1.4 * GIB,
                ),
                pod(
                    "pi-k3s-runner-m4qzt",
                    "api",
                    "garage-pi",
                    4 * MIN,
                    960.0,
                    0.8 * GIB,
                ),
                pod(
                    "pi-k3s-runner-c9d8h",
                    "webshop",
                    "attic-nuc",
                    2 * MIN,
                    1090.0,
                    0.6 * GIB,
                ),
            ],
            vitals: Some(Vitals {
                hostname: "garage-pi".into(),
                load: 3.4,
                cpus: 4.0,
                temp_milli_c: Some(58000.0),
                mem_total: 8.0 * GIB,
                mem_available: 3.9 * GIB,
                uptime: 900_000.0,
                throttled: None,
                k3s_restarts: None,
            }),
        }],
        github: GithubState {
            ok: true,
            error: None,
            warning: None,
            checked_at: Some(now - 6000),
            rate_remaining: Some(4720),
            paused_until: None,
        },
        repos,
        jobs,
    }
}

/// A month of finished jobs, for the run-time estimates.
pub fn history(now: i64) -> Vec<HistoryRecord> {
    let mut r = Rng(7);
    // The sampled peaks come from their own generator, so the jobs above stay exactly as they
    // were (the run-time estimates and their tests depend on them).
    let mut peaks = Rng(11);
    let mut out = vec![];
    let mut id = 100u64;
    for d in (0..30).rev() {
        let day_start = (now - d * DAY).div_euclid(DAY) * DAY;
        let n = 5 + (r.next() * 9.0) as usize;
        for _ in 0..n {
            let repo = REPOS[(r.next() * 2.6) as usize];
            let ds = defs(repo);
            let def = &ds[(r.next() * ds.len() as f64) as usize];
            let hour = 9 + (r.next() * 10.0) as i64 + if r.next() < 0.15 { 4 } else { 0 };
            let created = day_start + hour * HOUR + (r.next() * HOUR as f64) as i64;
            if created > now - 30 * MIN {
                continue;
            }
            let afternoon = (14..=16).contains(&hour);
            let wait =
                (1.0 + r.next() * 3.0 + if afternoon { 6.0 * r.next() } else { 0.0 }) * MIN as f64;
            let slower = if def.name.starts_with("Browser") && d < 15 {
                1.3
            } else {
                1.0
            };
            let run = def.mins * MIN as f64 * (0.85 + r.next() * 0.3) * slower;
            let flaky = def.name.starts_with("Browser") && r.next() < 0.18;
            let fail = flaky || r.next() < if d < 15 { 0.1 } else { 0.16 };
            let mut rec = |result: &str, at: i64| {
                let started = at + wait as i64;
                out.push(HistoryRecord {
                    id,
                    repo: repo.into(),
                    name: def.name.into(),
                    branch: None,
                    result: Some(result.into()),
                    started: Some(started),
                    completed: Some(started + run as i64),
                    steps: vec![],
                    cpu_peak: Some((700.0 + peaks.next() * 900.0).round()),
                    mem_peak: Some(((0.4 + peaks.next() * 1.8) * GIB).round()),
                    target: Some("demo".into()),
                });
                id += 1;
            };
            rec(if fail { "failure" } else { "success" }, created);
            if flaky {
                rec("success", created + 40 * MIN); // re-run on the same commit passes
            }
        }
    }
    out
}

/// The log the demo shows for any job.
pub fn log() -> String {
    [
        "##[group]Run npm run test:browser",
        "[command]/usr/bin/npm run test:browser",
        "##[endgroup]",
        "  ✓ adds an item to the cart (1.2s)",
        "  ✓ applies a discount code (0.9s)",
        "  ✗ shows the rounded total at checkout (5.0s)",
        "    Timed out waiting for selector \"[data-test=total]\"",
        "##[error]1 of 14 browser tests failed.",
        "##[error]Process completed with exit code 1.",
    ]
    .join("\n")
}
